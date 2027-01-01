// Work goes on when the person turns to another mode: it is seen from there, a request is
// answered there, and there is a way to it and back. The assistant is SIMULATED.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

const TASK = "Say what a quay is for. [simulate: slow]";
const ASKING = "Add a line. [simulate: ask later]";

part("modes-work", async ({ run, docs, ui, step }) => {
  let project;
  const page = () => ui.page();
  const corner = (words) =>
    page().getByRole("button", { name: `In the background: ${words}`, exact: true });
  const list = () => page().getByRole("dialog", { name: "In the background" });
  const mark = (name) => page().locator(`[data-mode-name="${name}"]`);
  const open = (name) => page().locator(`[data-mode-name="${name}"][aria-current]`);
  const theme = async (name) => {
    const saved = await run.app.invoke("settings_load");
    await run.app.invoke("settings_save", { settings: { ...saved, theme: name } });
  };

  await step("work goes on behind another mode, which says so", async () => {
    await run.start();
    project = await ui.openSample();
    await ui.go(docs.guide);
    await ui.layout("Build").click();
    await ui.box("Build").waitFor();
    await ui.say(TASK);
    await until(() => run.agent("waiting").length > 0, "the assistant to work");
    await ui.layout("Browse").click();
    await mark("Internet").click();
    await open("Internet").waitFor();
    assert.equal(await page().getByText("Harbour guide").count(), 0, "a tab of the project");
    await corner("1 running").waitFor();
    await page().getByRole("button", { name: "Work, 1 running", exact: true }).waitFor();
    await run.shot("seen from Internet");
  });

  await step("the list says what runs, over a page too", async () => {
    await ui.go(docs.ferry);
    const kept = await run.app.invoke("tab_list", { workspaceId: project.id });
    assert.ok(!kept.some((t) => t.url === docs.ferry), "the project got the tab");
    await corner("1 running").click();
    await list().getByRole("heading", { name: "Running" }).waitFor();
    await list().getByText("Harbour tides:").waitFor();
    await run.shot("what runs");
    await page().keyboard.press("Escape");
    await list().waitFor({ state: "detached" });
    assert.equal(
      await page().evaluate(() => document.activeElement?.getAttribute("aria-haspopup")),
      "dialog",
      "the keyboard goes back to the button",
    );
  });

  await step("one press goes to the work, and another one back", async () => {
    await corner("1 running").click();
    await list()
      .getByRole("button", { name: /Say what a quay is for/ })
      .click();
    await ui.rail().waitFor();
    await ui.messages().getByText("Say what a quay is for.").first().waitFor();
    await corner("1 running").click();
    await ui.button("Back to Internet", list()).click();
    await open("Internet").waitFor();
    await run.app.page((p) => p.url() === docs.ferry, "the page of before");
  });

  await step("a request is answered without leaving", async () => {
    await mark("Work").click();
    await ui.layout("Build").click();
    await ui.rail().waitFor();
    await ui.button("New conversation").first().click();
    await ui.say(ASKING, "Build");
    await until(() => run.agent("run").length > 1, "the second build", 60_000);
    await ui.layout("Browse").click();
    await mark("Study").click();
    await open("Study").waitFor();
    run.open("later");
    const card = page().getByRole("dialog", { name: "A build needs you" });
    await card.waitFor({ timeout: 30_000 });
    await run.shot("a request in Study");
    // A click that was meant for something else can't answer it.
    await page().waitForTimeout(700);
    await ui.yes(card).click();
    await until(
      async () => (await run.app.invoke("agent_questions")).length === 0,
      "the answer to arrive",
    );
    assert.equal(await open("Study").count(), 1);
  });

  await step("what a restart cut off is said, and leads back to it", async () => {
    await mark("Internet").click();
    await open("Internet").waitFor();
    await theme("dark");
    await run.close({ anyway: true });
    await run.start();
    await page()
      .getByRole("list", { name: "Modes" })
      .getByRole("button", { name: "Internet", exact: true })
      .click();
    await run.app.page((p) => p.url() === docs.ferry, "the page of before");
    await page()
      .getByRole("button", { name: /^In the background: 1 stopped$/ })
      .click();
    await run.shot("what stopped, dark");
    await list()
      .getByRole("button", { name: /Say what a quay is for/ })
      .click();
    await ui.rail().waitFor();
    await ui.messages().getByText("Say what a quay is for.").first().waitFor();
    noProblems(run);
  });
});
