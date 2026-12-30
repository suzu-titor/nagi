// The modes a person makes of their life: what the start screen offers, what each of them
// keeps, and putting one away and bringing it back. No assistant runs.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

part("modes-places", async ({ run, docs, ui, step }) => {
  const page = () => ui.page();
  const tiles = () => page().getByRole("list", { name: "Modes" });
  const mark = (name) => page().locator(`[data-mode-name="${name}"]`);
  const place = (name) => page().locator(`[data-place-name="${name}"]`);
  const open = (name) => page().locator(`[data-mode-name="${name}"][aria-current]`);
  const project = (name) => page().locator(`[data-place-name="${name}"][aria-current]`);
  const menu = async (name, item) => {
    await mark(name).click({ button: "right" });
    await ui.menu(item).click();
  };
  const talk = (workspaceId) => run.app.invoke("thread_create", { workspaceId, origin: "browse" });
  const find = async (name) =>
    (await run.app.invoke("space_list")).find((s) => s.name === name && s.removedAt === null);
  const inside = async (name) => (await find(name)).projects.map((p) => p.id);
  const loaded = (url) => run.app.page((p) => p.url() === url, url);
  let harbour;

  await step("the first start offers Internet, Study and Work", async () => {
    await run.start();
    await tiles().waitFor();
    const names = await tiles().locator(".sp-name").allTextContents();
    assert.deepEqual(names, ["Internet", "Study", "Work", "New mode"]);
    await run.shot("first start");
  });

  await step("each has tabs of its own, one press apart", async () => {
    await ui.button("Study", tiles()).click();
    await open("Study").waitFor();
    await ui.go(docs.guide);
    await run.shot("Study");
    await mark("Internet").click();
    await open("Internet").waitFor();
    await page().getByText("Conversations here are kept until Nagi closes.").waitFor();
    await ui.go(docs.ferry);
    const study = await find("Study");
    const kept = await run.app.invoke("tab_list", { workspaceId: study.homeId });
    assert.ok(kept.some((t) => t.url === docs.guide));
    assert.ok(!kept.some((t) => t.url === docs.ferry));
  });

  await step("one is made from the sidebar, and says whose sign-ins it uses", async () => {
    await page().locator(".mo-more").click();
    await ui.menu("New mode…").click();
    const dialog = page().getByRole("dialog", { name: "New mode" });
    await dialog.getByText("You stay signed in to the same sites in every mode").waitFor();
    await dialog.getByLabel("Name").fill("Band practice");
    await dialog.getByLabel("Sound").check({ force: true });
    await dialog.getByLabel("Clay").check({ force: true });
    await run.shot("new mode");
    await ui.button("Make mode", dialog).click();
    await mark("Band practice").waitFor();
  });

  await step("a project goes to Work, and moves to another mode and back", async () => {
    await ui.command("start screen");
    harbour = await ui.openSample();
    await open("Work").waitFor();
    assert.deepEqual(await inside("Work"), [harbour.id]);
    await ui.go(docs.guide);
    await place("Harbour tides").click({ button: "right" });
    await ui.menu("Move to mode").click();
    await page().getByRole("menuitemradio", { name: "Band practice" }).click();
    await open("Band practice").waitFor();
    assert.deepEqual(await inside("Band practice"), [harbour.id]);
    await run.shot("in another mode");
    await ui.button("Undo").click();
    await open("Work").waitFor();
    await until(async () => (await inside("Work")).length === 1, "the way back");
    await place("Harbour tides").click({ button: "right" });
    await ui.menu("Move to mode").click();
    await page().getByRole("menuitemradio", { name: "Band practice" }).click();
    await open("Band practice").waitFor();
  });

  await step("keys open a mode as it was left, layout and all, and go back", async () => {
    await ui.layout("Research").click();
    await page().keyboard.press("Control+Shift+Digit2");
    await open("Study").waitFor();
    await loaded(docs.guide);
    assert.equal(await ui.layout("Browse").getAttribute("aria-checked"), "true");
    await page().keyboard.press("Control+Shift+Digit4");
    await open("Band practice").waitFor();
    await until(
      async () => (await ui.layout("Research").getAttribute("aria-checked")) === "true",
      "Research, as it was left",
    );
    await ui.layout("Browse").click();
    await project("Harbour tides").waitFor();
    await page().keyboard.press("Control+Shift+Backquote");
    await open("Study").waitFor();
  });

  await step("after a restart a mode has its conversations, and Internet does not", async () => {
    const [study, internet] = [await find("Study"), await find("Internet")];
    await talk(study.homeId);
    await talk(internet.homeId);
    await run.close();
    await run.start();
    await tiles().waitFor();
    const left = (workspaceId) => run.app.invoke("thread_list", { workspaceId });
    assert.equal((await left(study.homeId)).length, 1);
    assert.equal((await left(internet.homeId)).length, 0);
    await run.shot("start screen");
    await ui.button("Band practice", tiles()).click();
    await project("Harbour tides").waitFor();
    await mark("Study").click();
    await loaded(docs.guide);
  });

  await step("one that is put away comes back with all it had", async () => {
    await menu("Band practice", "Archive mode");
    await until(async () => (await mark("Band practice").count()) === 0, "the mode to go");
    await mark("Study").click();
    await ui.menu("Arrange modes…").click();
    const all = page().getByRole("dialog", { name: "Arrange modes" });
    await run.shot("arrange");
    await all
      .getByRole("list", { name: "Archived modes" })
      .getByRole("button", { name: "Bring back" })
      .click();
    await all
      .getByRole("list", { name: "Modes", exact: true })
      .getByText("Band practice")
      .waitFor();
    await ui.button("Move up Band practice", all).click();
    await until(async () => {
      const names = (await run.app.invoke("space_list")).map((s) => s.name);
      return names.indexOf("Band practice") === 2;
    }, "the new order");
    await page().keyboard.press("Escape");
    assert.deepEqual(await inside("Band practice"), [harbour.id]);
  });

  await step("removing one keeps its project, and can be undone", async () => {
    await mark("Band practice").click();
    await project("Harbour tides").waitFor();
    await menu("Band practice", "Remove mode");
    await page().getByText("Removed Band practice. Its project is in Work.").waitFor();
    // The project was open, and stays open.
    await open("Work").waitFor();
    await project("Harbour tides").waitFor();
    await run.shot("removed");
    await ui.button("Undo").click();
    await open("Band practice").waitFor();
    await menu("Band practice", "Remove mode");
    await open("Work").waitFor();
    await run.close();
    await run.start();
    await tiles().waitFor();
    assert.equal(await find("Band practice"), undefined);
    assert.deepEqual(await inside("Work"), [harbour.id]);
    noProblems(run);
  });
});
