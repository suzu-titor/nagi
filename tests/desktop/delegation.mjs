// Several questions waiting at once, and stopping one helper of two. SIMULATED.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { alive } from "./suite.mjs";

part("delegation", async ({ run, ui, step }) => {
  let project;
  const decisions = () => run.agent("decision").map((d) => [d.command, d.behavior]);

  await step("two questions from one run wait together and answers do not cross", async () => {
    await run.start();
    project = await ui.openSample();
    await ui.showConversation();
    await ui.say("[simulate: two questions] Check twice.", "Build");
    await ui.asks().nth(1).waitFor({ timeout: 30_000 });
    await run.shot("two questions");
    const second = ui.asks().filter({ hasText: "echo second-question" });
    await ui.button("Don't allow", second).click();
    await ui.button("Allow once", ui.asks().filter({ hasText: "echo first-question" })).click();
    await ui.lastRun(project.id);
    assert.deepEqual(decisions().sort(), [
      ["echo first-question", "allow"],
      ["echo second-question", "deny"],
    ]);
    await ui.button("Discard changes").click();
    await until(() => run.workingCopies().length === 0, "the copy to go");
  });

  await step("two helpers can each ask, and each gets its own answer", async () => {
    await ui.say("[simulate: delegate asking] Delegate.", "Build");
    await ui.ask("Helper beta").waitFor({ timeout: 30_000 });
    await ui.ask("Helper alpha").waitFor();
    await run.shot("helpers asking");
    await ui.button("Don't allow", ui.ask("Helper beta")).click();
    await ui.button("Allow once", ui.ask("Helper alpha")).click();
    await ui.lastRun(project.id);
    const mine = decisions().filter(([c]) => c.startsWith("echo helper-"));
    assert.deepEqual(mine.sort(), [
      ["echo helper-alpha", "allow"],
      ["echo helper-beta", "deny"],
    ]);
    await ui.button("Discard changes").last().click();
  });

  await step("a cancelled helper stops alone and the lead still finishes", async () => {
    const before = run.agent("helper-end").length;
    await ui.say("[simulate: delegate staying] Delegate.", "Build");
    await until(
      () =>
        run
          .agent("helper-end")
          .slice(before)
          .some((e) => e.name === "alpha"),
      "helper alpha to finish",
      30_000,
    );
    const beta = run.agent("helper-start").findLast((e) => e.name === "beta").by;
    await ui
      .conversation()
      .getByRole("button", { name: /^Helper beta/ })
      .last()
      .click();
    await ui.button("Stop this helper").click();
    await until(() => !alive(beta), "helper beta to end");
    const done = await ui.lastRun(project.id);
    const content = await ui.thread(project.id);
    const states = content.helpers
      .filter((h) => h.thread.parentRunId === done.id)
      .map((h) => [h.thread.title, h.runs.at(-1).state]);
    assert.deepEqual(states.sort(), [
      ["Helper alpha", "done"],
      ["Helper beta", "cancelled"],
    ]);
  });
});
