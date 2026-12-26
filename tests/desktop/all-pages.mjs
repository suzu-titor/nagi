// Properties of pages, and all pages of a notebook as a table and as a board, through the
// real store and across a restart.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

part("all-pages", async ({ run, ui, step }) => {
  let project;
  let book;
  const page = () => ui.page();
  const button = (name, within) => (within ?? page()).getByRole("button", { name, exact: true });
  const grid = () => page().getByRole("grid", { name: "All pages" });
  const column = (name) => page().getByRole("region", { name, exact: true });
  const cards = () => run.app.invoke("note_cards", { workspaceId: project.id });
  const valuesOf = async (title) => (await cards()).find((c) => c.title === title)?.props ?? {};
  const saved = async () =>
    (await run.app.invoke("notebook_list", { workspaceId: project.id })).find(
      (b) => b.id === book.id,
    );

  await step("the pages of a notebook are shown together", async () => {
    await run.start();
    project = await ui.openSample();
    book = await run.app.invoke("notebook_create", {
      ...{ workspaceId: project.id, title: "Harbour", color: "green", symbol: "compass" },
      texture: "cloth",
    });
    for (const [title, body] of [
      ["Tides", "- [x] Read the gauge\n- [ ] Draw it #chart"],
      ["Boats", "Two of them."],
      ["Anchors", "One is lost."],
    ]) {
      await run.app.invoke("note_create", {
        ...{ workspaceId: project.id, notebookId: book.id, title, body, sources: [] },
      });
    }
    // Where the person was is what the project opens with.
    const { id: workspaceId } = project;
    await ui.command("close project");
    await page().locator(".gr").waitFor();
    await ui.openProject(project.name);
    await ui.showNotebook();
    const load = () => run.app.invoke("session_load", { workspaceId });
    const state = await until(load, "the project to have a session");
    await ui.command("close project");
    await page().locator(".gr").waitFor();
    Object.assign(state, { openNotebookId: book.id, openNoteId: "all", notebookFull: true });
    await run.app.invoke("session_save", { workspaceId, state });
    await ui.openProject(project.name);
    await ui.showNotebook();
    await grid().getByRole("button", { name: "Tides", exact: true }).waitFor();
    assert.equal(await grid().getByText("1 of 2").count(), 1);
    assert.equal(await grid().getByText("#chart").count(), 1);
    await run.shot("the table");
  });

  await step("a property is added and filled in, in the cell", async () => {
    await button("Add property", grid()).click();
    const dialog = page().getByRole("dialog", { name: "New property" });
    await dialog.getByRole("textbox", { name: "Name" }).fill("Length");
    await dialog.getByRole("combobox").selectOption("number");
    await button("Add property", dialog).click();
    await dialog.waitFor({ state: "detached" });
    await button("Length: empty", grid()).nth(1).click();
    await page().keyboard.type("7,5");
    await page().keyboard.press("Enter");
    await button("Length: 7.5", grid()).waitFor();
    const [field] = (await saved()).fields;
    await until(async () => (await valuesOf("Boats"))[field.id] === 7.5, "the number to be saved");
  });

  await step("a board is made, and cards move by key and by hand", async () => {
    await page().getByRole("radio", { name: "Board" }).click();
    await button("Add Status").click();
    await column("To do").waitFor();
    await button("Boats", column("No Status")).focus();
    await page().keyboard.press("Alt+ArrowRight");
    await button("Boats", column("To do")).waitFor();
    await column("No Status")
      .locator("li", { hasText: "Tides" })
      .dragTo(column("Doing").getByRole("heading"));
    await button("Tides", column("Doing")).waitFor();
    await run.shot("the board");
    await column("Done").getByRole("button", { name: "New page in Done" }).click();
    await column("Done").getByRole("textbox", { name: "Page title" }).fill("Ropes");
    await page().keyboard.press("Enter");
    const status = (await saved()).fields[1];
    const done = status.options.find((o) => o.name === "Done").id;
    await until(async () => (await valuesOf("Ropes"))[status.id] === done, "the new page");
  });

  await step("everything is there after a restart", async () => {
    assert.equal(await run.close(), 0);
    await run.start();
    await ui.openProject(project.name);
    await ui.showNotebook();
    await button("Tides", column("Doing")).waitFor();
    await button("Boats", column("To do")).waitFor();
    await button("Ropes", column("Done")).click();
    const properties = page().getByRole("region", { name: "Properties" });
    await button("Status: Done", properties).waitFor();
    await run.shot("properties of a page");
    await button("Status: Done", properties).click();
    await page().getByRole("option", { name: "Doing" }).click();
    await button("Status: Doing", properties).waitFor();
    await noProblems(run);
  });
});
