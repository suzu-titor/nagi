// Spaces: what the start screen offers, and what each of them keeps. No assistant runs.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

part("spaces", async ({ run, docs, ui, step }) => {
  const page = () => ui.page();
  const tiles = () => page().getByRole("list", { name: "Spaces" });
  const head = (name) => page().locator("button.sb-project").filter({ hasText: name });
  const go = async (name) => {
    await head("").click();
    await page().getByRole("menuitem", { name, exact: true }).click();
  };
  const talk = async (workspaceId) =>
    run.app.invoke("thread_create", { workspaceId, origin: "browse" });
  const spaces = () => run.app.invoke("space_list");
  const find = async (name) => (await spaces()).find((s) => s.name === name);

  await step("the first start offers Internet, Study and Work", async () => {
    await run.start();
    await tiles().waitFor();
    const names = await tiles().locator(".sp-name").allTextContents();
    assert.deepEqual(names, ["Internet", "Study", "Work", "New space"]);
    await run.shot("first start");
  });

  await step("each has tabs of its own", async () => {
    await ui.button("Study", tiles()).click();
    await head("Study").waitFor();
    await ui.go(docs.guide);
    await run.shot("Study");
    await go("Internet");
    await head("Internet").waitFor();
    await page().getByText("Conversations here are kept until Nagi closes.").waitFor();
    await ui.go(docs.ferry);
    const study = await find("Study");
    const kept = await run.app.invoke("tab_list", { workspaceId: study.homeId });
    assert.ok(kept.some((t) => t.url === docs.guide));
    assert.ok(!kept.some((t) => t.url === docs.ferry));
  });

  await step("one is made, with a name, an icon and a colour", async () => {
    await go("Go to the start screen");
    await ui.button("New space", tiles()).click();
    const dialog = page().getByRole("dialog", { name: "New space" });
    await dialog.getByLabel("Name").fill("Band practice");
    await dialog.getByLabel("Sound").check({ force: true });
    await dialog.getByLabel("Clay").check({ force: true });
    await run.shot("new space");
    await ui.button("Make space", dialog).click();
    await ui.button("Band practice", tiles()).waitFor();
  });

  await step("a project goes to Work, and moves to another space", async () => {
    const project = await ui.openSample();
    assert.deepEqual((await find("Work")).projectIds, [project.id]);
    await head("Harbour tides").click();
    await page().getByRole("menuitem", { name: "Move to space" }).click();
    await page().getByRole("menuitemradio", { name: "Band practice" }).click();
    await until(async () => (await find("Band practice")).projectIds.length === 1, "the move");
    await run.shot("in another space");
    await go("No project");
    await head("Band practice").waitFor();
    const inside = page().getByRole("list", { name: "Projects in this space" });
    await inside.getByRole("button", { name: "Harbour tides" }).click();
    await head("Harbour tides").waitFor();
  });

  await step("after a restart a space has its conversations, and Internet does not", async () => {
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
    await ui.button("Study", tiles()).click();
    await run.app.page((p) => p.url() === docs.guide, "the page of Study");
  });

  await step("removing one asks first, and its project goes back to Work", async () => {
    await go("Go to the start screen");
    await tiles().getByText("Band practice").hover();
    await ui.button("More for Band practice", tiles()).click();
    await page().getByRole("menuitem", { name: "Remove space…" }).click();
    const dialog = page().getByRole("dialog", { name: "Remove Band practice?" });
    await dialog.getByText("Its project moves to Work").waitFor();
    await run.shot("removing");
    await ui.button("Remove space", dialog).click();
    await until(async () => !(await find("Band practice")), "the space to go");
    assert.equal((await find("Work")).projectIds.length, 1);
    await page().locator(".gr-project").filter({ hasText: "Harbour tides" }).waitFor();
    noProblems(run);
  });
});
