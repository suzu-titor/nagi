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

  await step("a message can have its helpers work one after the other", async () => {
    await ui.newConversation();
    await ui.modeChoice("Build").click();
    await ui.button("as many as it needs").click();
    await ui.page().getByRole("menuitemradio", { name: "One at a time" }).click();
    const before = run.agent().length;
    await ui.say("[simulate: delegate in turn] Delegate.", "Build");
    await ui.button("2 agents working").waitFor({ timeout: 30_000 });
    await run.shot("one helper at a time");
    await ui.lastRun(project.id);
    const order = run
      .agent()
      .slice(before)
      .filter((e) => e.event.startsWith("helper-") && e.event !== "helper-delegate")
      .map((e) => `${e.event} ${e.name}`);
    assert.deepEqual(order, [
      "helper-start alpha",
      "helper-end alpha",
      "helper-start beta",
      "helper-end beta",
    ]);
    await ui.button("Discard changes").last().click();
  });

  await step("a helper is stopped from the line that says who works", async () => {
    await ui.newConversation();
    const from = run.agent("helper-start").length;
    await ui.say("[simulate: delegate staying] Delegate.", "Build");
    const started = () => run.agent("helper-start").slice(from);
    await until(() => started().some((e) => e.name === "beta"), "helper beta to start", 30_000);
    await ui
      .page()
      .getByRole("button", { name: /^\d agents? working$/ })
      .click();
    await run.shot("who works");
    await ui.button("Stop Helper beta").click();
    const beta = started().find((e) => e.name === "beta").by;
    await until(() => !alive(beta), "helper beta to end");
    await ui.lastRun(project.id);
    await ui.button("Discard changes").last().click();
  });

  await step("with every change to be approved, a refused edit never happens", async () => {
    const settings = await run.app.invoke("settings_load");
    const ai = { ...settings.ai, approvals: "all" };
    await run.app.invoke("settings_save", { settings: { ...settings, ai } });
    await ui.newConversation();
    await ui.say("Add a line.", "Build");
    await ui.button("Allow once").click({ timeout: 30_000 });
    await ui.asks().filter({ hasText: "wants to change a file" }).waitFor();
    await run.shot("asks about a file");
    await ui.button("Don't allow").click();
    const done = await ui.lastRun(project.id);
    assert.equal(done.review, "none");
    assert.deepEqual(decisions().at(-1), ["edit index.html", "deny"]);
    assert.equal(run.agent("run").at(-1).args.includes("manual"), true);
    await run.app.invoke("settings_save", { settings });
  });
});
