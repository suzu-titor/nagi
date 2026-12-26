// Pages that point to each other: a folder of Markdown brought in, links followed and seen from
// the other side, today's page, a template, Ctrl+K, and all of it after a restart.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

const VAULT = {
  "Harbour.md":
    "---\nstatus: open\ntags: [sea]\n---\n# Harbour\n\nBefore you cross, read **[[Tide tables]]** twice.\n",
  "Tide tables.md": "High water comes [later](Moon.md) every day.\n",
  "Moon.md": "The Tide tables follow it. More at https://a.example/tide-tables\n",
  "Visit.md": "## {{date:YYYY}}\n\n- [ ] Read the gauge\n",
  ".obsidian/ignored.md": "Not a page.\n",
};

part("linked", async ({ run, ui, step }) => {
  const page = () => ui.page();
  const pagesNav = () => page().getByRole("navigation", { name: "Pages" });
  const pageRow = (name) => ui.button(name, pagesNav());
  const links = () => page().getByRole("region", { name: "Links to this page" });
  const titled = (title) =>
    until(async () => (await ui.noteTitle().inputValue()) === title, `the page "${title}"`);
  const cards = () => run.app.invoke("note_cards", { workspaceId: project.id });
  const palette = async (words, option) => {
    await page().keyboard.press("Control+k");
    await page()
      .getByRole("combobox", { name: /^Search commands/ })
      .fill(words);
    await page().getByRole("option", { name: option }).first().click();
  };
  const vault = join(run.root, "Pilot book");
  let project;
  let today;

  await step("a folder of Markdown becomes a notebook, and stays as it was", async () => {
    for (const [name, text] of Object.entries(VAULT)) {
      mkdirSync(join(vault, name, ".."), { recursive: true });
      writeFileSync(join(vault, name), text);
    }
    await run.start();
    project = await ui.openSample();
    const got = await run.app.invoke("note_import", { workspaceId: project.id, directory: vault });
    assert.deepEqual([got.pages, got.notebooks, got.links], [4, 1, 2]);
    assert.deepEqual(got.leftOut, []);
    for (const [name, text] of Object.entries(VAULT)) {
      assert.equal(readFileSync(join(vault, name), "utf8"), text);
    }
    assert.equal(readdirSync(vault).length, 5);
  });

  await step("Ctrl+K finds a page while the notebook was never opened", async () => {
    assert.equal(await page().getByRole("region", { name: "Notebook" }).isVisible(), false);
    await palette("harbour", /^Harbour\b.*Pilot book/);
    await titled("Harbour");
    await run.shot("found");
  });

  await step("a link leads to its page, which knows who points to it", async () => {
    await page().locator(".nb-editor").getByText("Tide tables").click();
    await titled("Tide tables");
    await links().getByRole("heading", { name: "Linked from" }).waitFor();
    const from = links().getByRole("button", { name: /^Harbour/ });
    // Read as words, without the marks of Markdown.
    assert.match(await from.textContent(), /Before you cross, read Tide tables twice\./);
    await run.shot("linked from");
  });

  await step("a name becomes a link, and an address is left alone", async () => {
    await links()
      .getByRole("button", { name: /Mentioned without a link/ })
      .click();
    await ui.button("Link “Tide tables” in Moon").click();
    await links().getByRole("button", { name: /^Moon/ }).waitFor();
    const all = await cards();
    const id = (title) => all.find((c) => c.title === title).id;
    const { body } = (
      await run.app.invoke("note_list", { workspaceId: project.id, notebookId: null })
    ).find((n) => n.title === "Moon");
    assert.equal(
      body.trim(),
      `The [Tide tables](nagi:note/${id("Tide tables")}) follow it. More at https://a.example/tide-tables`,
    );
    await until(
      async () =>
        (await links()
          .getByRole("button", { name: /Mentioned/ })
          .count()) === 0,
      "no mention to be left",
    );
    await links().getByRole("button", { name: /^Moon/ }).click();
    await titled("Moon");
  });

  await step("a page becomes a template, and a new page starts from it", async () => {
    await palette("visit", /^Visit\b.*Pilot book/);
    await titled("Visit");
    await ui.button("More for this page").click();
    await ui.menu("Use as a template").click();
    await until(
      async () => (await cards()).some((c) => c.template && c.title === "Visit"),
      "the template",
    );
    const full = ui.button("Open full width").first();
    if (await full.isVisible()) await full.click();
    await pagesNav().getByRole("list", { name: "Templates" }).waitFor();
    await pageRow("New page").click();
    await run.shot("new page");
    await ui.menu("Visit").click();
    await titled("");
    await page().keyboard.type("Second visit");
    await ui.noteBody().getByText("Read the gauge").waitFor();
    await until(
      async () => (await cards()).some((c) => c.title === "Second visit" && c.tasks[1] === 1),
      "the new page to be saved",
    );
  });

  await step("today has one page, however often it is asked for", async () => {
    await palette("today", /^Today's page/);
    const year = String(new Date().getFullYear());
    await until(async () => (await ui.noteTitle().inputValue()).includes(year), "today's page");
    today = await ui.noteTitle().inputValue();
    await ui.noteBody().click();
    await page().keyboard.type("Fog until noon.");
    await until(
      async () =>
        (await run.app.invoke("note_list", { workspaceId: project.id, notebookId: null })).some(
          (n) => n.title === today && n.body === "Fog until noon.",
        ),
      "today's page to be saved",
    );
    await palette("harbour", /^Harbour\b.*Pilot book/);
    await titled("Harbour");
    await palette("today", /^Today's page/);
    await titled(today);
    assert.equal((await cards()).filter((c) => c.day).length, 1);
    await run.shot("today");
  });

  await step("the library shows the tag and the map, and both lead back to a page", async () => {
    await ui.button("Notebooks").first().click();
    const library = page().getByRole("region", { name: "Notebooks", exact: true });
    await ui.button("#sea", library).click();
    await library
      .getByRole("list", { name: "Pages with #sea" })
      .getByRole("button", { name: /^Harbour/ })
      .waitFor();
    await library.getByRole("radio", { name: "Map" }).click();
    const list = library.getByRole("listbox", { name: "Pages on the map" });
    await list.focus();
    await page().keyboard.type("tide");
    await library.locator(".map-foot").getByText("linked with 2 pages").waitFor();
    // Something is drawn, and then nothing moves any more.
    const drawn = () => library.locator("canvas").evaluate((c) => c.toDataURL().length);
    let before = 0;
    await until(async () => {
      const now = await drawn();
      const still = now === before && now > 5_000;
      before = now;
      return still;
    }, "the map to settle");
    await run.shot("map");
    await page().keyboard.press("Enter");
    await titled("Tide tables");
    await ui.button("Notebooks").first().click();
    await library.getByRole("radio", { name: "Covers" }).click();
    await ui.button("Today", library).click();
    await titled(today);
  });

  await step("everything is there after a restart", async () => {
    assert.equal(await run.close(), 0);
    await run.start();
    if (!(await page().locator(".sh").isVisible())) await ui.openProject(project.name);
    await titled(today);
    await ui.noteBody().getByText("Fog until noon.").waitFor();
    await palette("tide tables", /^Tide tables\b.*Pilot book/);
    await titled("Tide tables");
    for (const name of [/^Harbour/, /^Moon/]) {
      await links().getByRole("button", { name }).waitFor();
    }
    await pagesNav().getByRole("list", { name: "Templates" }).waitFor();
    assert.deepEqual(
      await pagesNav().getByRole("list", { name: "Templates" }).locator("button").allTextContents(),
      ["Visit"],
    );
    assert.ok(existsSync(vault));
    await run.shot("after a restart");
    noProblems(run);
  });
});
