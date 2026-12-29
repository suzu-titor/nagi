// Projects as containers in the sidebar of Browse: folding, moving tabs between them by hand
// and by menu, their order, many tabs in many of them, and none of it loading a page.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

const NAMES = ["Pier lights", "Lantern", "Field notes", "Parser", "Shelves", "Recipes", "Garden"];

part("modes-projects", async ({ run, docs, ui, step }) => {
  const page = () => ui.page();
  const head = (name) => page().locator(`[data-place-name="${name}"]`);
  const holder = (name) =>
    page()
      .locator(".pj")
      .filter({ has: head(name) });
  const active = (name) => page().locator(`[data-place-name="${name}"][aria-current]`);
  const rows = (name) => holder(name).locator("[data-tab], [data-line]");
  const tabsOf = async (project) =>
    (await run.app.invoke("tab_list", { workspaceId: project.id })).map((t) => t.url);
  const all = {};
  /** Presses on one thing and lets go over another. */
  const drag = async (from, to, during) => {
    const [a, b] = [await from.boundingBox(), await to.boundingBox()];
    await page().mouse.move(a.x + 60, a.y + a.height / 2);
    await page().mouse.down();
    await page().mouse.move(a.x + 64, a.y + a.height / 2 + 8, { steps: 3 });
    await page().mouse.move(b.x + 60, b.y + b.height / 2, { steps: 12 });
    await during?.();
    await page().mouse.up();
  };

  await step("eight projects with sixty tabs lie folded, and load no page", async () => {
    await run.start();
    all["Harbour tides"] = await ui.openSample();
    await ui.go(docs.guide);
    for (const name of NAMES) {
      const project = await run.app.invoke("workspace_open_folder", { path: run.folder(name) });
      all[name] = project;
      for (let n = 0; n < 8; n += 1) {
        const url = `${docs.ferry}?${name.replace(" ", "-")}-${n}`;
        await run.app.invoke("tab_create", { workspaceId: project.id, url });
      }
    }
    await run.close();
    await run.start();
    await page()
      .getByRole("list", { name: "Modes" })
      .getByRole("button", { name: "Work", exact: true })
      .click();
    await head("Harbour tides").click();
    await active("Harbour tides").waitFor();
    await head("Garden").waitFor();
    await until(async () => /8 tabs/.test(await head("Garden").textContent()), "the count");
    await ui.button("Show the tabs of Lantern").click({ force: true });
    await rows("Lantern").nth(7).waitFor();
    await run.shot("eight projects");
    const pages = (await run.app.pagesNow()).map((p) => p.url());
    assert.ok(!pages.some((url) => url.startsWith(docs.ferry)), `loaded: ${pages}`);
  });

  await step("a tab of another project opens it there, as one press", async () => {
    const url = `${docs.ferry}?Lantern-3`;
    const id = (await run.app.invoke("tab_list", { workspaceId: all.Lantern.id })).find(
      (t) => t.url === url,
    ).id;
    await page().locator(`[data-line="${id}"]`).click();
    await active("Lantern").waitFor();
    await run.app.page((p) => p.url() === url, "that tab");
    await head("Harbour tides").click();
    await active("Harbour tides").waitFor();
    // It was opened by hand before, so it stays open.
    await rows("Lantern").nth(7).waitFor();
  });

  await step("a tab goes to another project from its menu, and back", async () => {
    await ui.newTab(docs.ferry);
    const mine = holder("Harbour tides").locator('[data-tab][aria-current="page"]');
    await mine.click({ button: "right" });
    await ui.menu("Move to project").click();
    await ui.menu("Garden").click();
    await page().getByText("Moved 1 tab to Garden").waitFor();
    assert.equal((await tabsOf(all.Garden)).at(-1), docs.ferry);
    await run.shot("moved");
    await ui.button("Undo").click();
    await until(async () => (await tabsOf(all.Garden)).length === 8, "the way back");
    assert.ok((await tabsOf(all["Harbour tides"])).includes(docs.ferry));
  });

  await step("a tab is dragged onto another project", async () => {
    const mine = holder("Harbour tides").locator('[data-tab][aria-current="page"]');
    await drag(mine, head("Pier lights"), async () => {
      await page().locator(".pj[data-over]").waitFor();
      await run.shot("over another project");
    });
    await until(async () => (await tabsOf(all["Pier lights"])).length === 9, "the tab to arrive");
    // And from a folded list of another project into the open one.
    await drag(rows("Lantern").first(), head("Harbour tides"));
    await until(async () => (await tabsOf(all.Lantern)).length === 7, "one of Lantern's to go");
  });

  await step("projects are ordered with the pointer and with the keyboard", async () => {
    const order = async () => {
      const work = (await run.app.invoke("space_list")).find((s) => s.id === "work");
      return work.projects.map((p) => p.id);
    };
    const was = await order();
    await ui.button("Hide the tabs of Lantern").click({ force: true });
    await drag(head("Garden"), head("Parser"));
    await until(async () => (await order()).join() !== was.join(), "a new order");
    const moved = await order();
    await head("Garden").focus();
    await page().keyboard.press("Alt+ArrowDown");
    await until(async () => (await order()).join() !== moved.join(), "one place further");
    assert.equal(
      await page().evaluate(() => document.activeElement?.dataset.placeName),
      "Garden",
      "the keyboard stays with it",
    );
    await page().keyboard.press("ArrowDown");
    await page().keyboard.press("Enter");
    const next = await page().evaluate(() => document.activeElement?.dataset.placeName);
    await active(next).waitFor();
  });

  await step("with the tabs on top, only the projects stand at the side", async () => {
    const saved = await run.app.invoke("settings_load");
    await run.app.invoke("settings_save", {
      settings: { ...saved, theme: "dark", frame: { ...saved.frame, tabs: "top" } },
    });
    await run.close();
    await run.start();
    await page()
      .getByRole("list", { name: "Modes" })
      .getByRole("button", { name: "Work", exact: true })
      .click();
    await head("Garden").waitFor();
    assert.equal(await page().locator(".pj [data-tab]").count(), 0);
    await page().locator('[data-region="tabs"] .pj-chip').click();
    await page().getByRole("menuitemradio", { name: "No project" }).waitFor();
    await run.shot("tabs on top, dark");
    await page().keyboard.press("Escape");
  });

  await step("everything is there after a restart, and an archived one comes back", async () => {
    await head("Shelves").click({ button: "right" });
    await ui.menu("Archive project").click();
    await until(async () => (await head("Shelves").count()) === 0, "it to go");
    await page().locator('[data-mode-name="Work"]').click();
    await ui.menu("Archived projects").click();
    await ui.menu("Shelves").click();
    await active("Shelves").waitFor();
    assert.equal((await tabsOf(all.Shelves)).length, 8);
    noProblems(run);
  });
});
