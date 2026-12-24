// Changes that waited while the project moved on. SIMULATED.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { git } from "./suite.mjs";

part("review", async ({ run, ui, step }) => {
  let project;
  const file = () => join(project.path, "index.html");
  const rewrite = (from, to) => {
    const text = readFileSync(file(), "utf8");
    assert.match(text, from);
    writeFileSync(file(), text.replace(from, to));
  };
  const proposeInNewConversation = async () => {
    await ui.newConversation();
    await ui.say("Add a line to the harbour page.", "Build");
    await ui.button("Allow once").click({ timeout: 30_000 });
    return ui.lastRun(project.id);
  };
  const fileFit = async (runId) => (await run.app.invoke("agent_proposal", { runId })).files[0];

  await step("two conversations propose changes to one file", async () => {
    await run.start();
    project = await ui.openSample();
    await ui.showConversation();
    const first = await proposeInNewConversation();
    const second = await proposeInNewConversation();
    assert.deepEqual((await fileFit(second.id)).alsoIn, [first.id]);
    await ui
      .proposal()
      .getByText(/Also changed by/)
      .waitFor();
  });

  await step("an edit elsewhere in the file is kept and said", async () => {
    rewrite(/<title>/, "<title>My own ");
    const { runs } = await ui.thread(project.id);
    assert.equal((await fileFit(runs.at(-1).id)).fit, "changed");
  });

  await step("an edit to the same lines blocks adding, and nothing is touched", async () => {
    rewrite(/<footer>/, '<footer class="mine">');
    const before = [readFileSync(file(), "utf8"), git(project.path, "status", "--porcelain=v2")];
    const { runs } = await ui.thread(project.id);
    const id = runs.at(-1).id;
    assert.equal((await fileFit(id)).fit, "conflict");
    await assert.rejects(run.app.invoke("agent_accept", { runId: id, paths: ["index.html"] }));
    assert.deepEqual(
      [readFileSync(file(), "utf8"), git(project.path, "status", "--porcelain=v2")],
      before,
    );
    assert.equal(git(project.path, "stash", "list"), "");
    await ui.newConversation();
    await until(async () => !(await ui.proposal().isVisible()), "an empty conversation");
  });
});
