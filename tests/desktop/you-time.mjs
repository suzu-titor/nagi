// You Time: browsing apart from any work, which goes on behind it. The assistant is SIMULATED.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

const TASK = "Say what a quay is for. [simulate: slow]";

part("you-time", async ({ run, docs, ui, step }) => {
  let project;
  const page = () => ui.page();
  const corner = (words) =>
    page().getByRole("button", { name: `In the background: ${words}`, exact: true });
  const list = () => page().getByRole("dialog", { name: "In the background" });
  const heading = () => page().getByRole("heading", { name: "You Time", exact: true });
  const theme = async (name) => {
    const saved = await run.app.invoke("settings_load");
    await run.app.invoke("settings_save", { settings: { ...saved, theme: name } });
  };

  await step("it leaves the project, and its work goes on", async () => {
    await run.start();
    project = await ui.openSample();
    await ui.go(docs.guide);
    await ui.layout("Build").click();
    await ui.box("Build").waitFor();
    await ui.say(TASK);
    await until(() => run.agent("waiting").length > 0, "the assistant to work");
    await ui.layout("Browse").click();
    await ui.button("You Time").click();
    await heading().waitFor();
    assert.equal(await page().getByRole("radiogroup", { name: "Layout" }).count(), 0);
    assert.equal(await page().getByText("Harbour guide").count(), 0, "a tab of the project");
    await corner("1 running").waitFor();
    await run.shot("You Time");
  });

  await step("its tabs are its own", async () => {
    await ui.go(docs.ferry);
    await run.app.page((p) => p.url() === docs.ferry, "a page of one's own");
    const kept = await run.app.invoke("tab_list", { workspaceId: project.id });
    assert.ok(!kept.some((t) => t.url === docs.ferry), "the project got the tab");
  });

  await step("the corner says what runs, over a page too", async () => {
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

  await step("it is still there after a restart", async () => {
    await theme("dark");
    await run.close();
    await run.start();
    await ui.button("Browse without a project").click();
    await heading().waitFor();
    await run.app.page((p) => p.url() === docs.ferry, "the page of before");
  });

  await step("what ended is said there, and leads back to it", async () => {
    // The restart cut the work off, which is news.
    const news = page().getByRole("button", { name: /^In the background: 1 stopped$/ });
    await news.click();
    await run.shot("what ended");
    await list()
      .getByRole("button", { name: /Say what a quay is for/ })
      .click();
    await ui.rail().waitFor();
    assert.equal(await heading().count(), 0);
    await ui.messages().getByText("Say what a quay is for.").first().waitFor();
  });

  await step("the button in the sidebar goes back to the project", async () => {
    await ui.layout("Browse").click();
    await ui.button("You Time").click();
    await heading().waitFor();
    await corner("All quiet").click();
    await list().getByText("Nothing is running.").waitFor();
    await run.shot("all quiet");
    await page().keyboard.press("Escape");
    await ui.button("Back to Harbour tides").click();
    await until(async () => (await heading().count()) === 0, "You Time to end");
    await ui.layout("Browse").waitFor();
    await run.app.page((p) => p.url() === docs.guide, "the project's page");
  });

  await step("nothing went wrong on the way", () => noProblems(run));
});
