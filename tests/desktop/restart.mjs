// Stopped, broken and cut-off runs. SIMULATED.
import assert from "node:assert/strict";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";
import { alive, git } from "./suite.mjs";

part(
  "restart and failures",
  async ({ run, ui, step }) => {
    let project;
    const fresh = async (text, mode) => {
      await ui.newConversation();
      await ui.say(text, mode);
    };

    await step("starts", async () => {
      await run.start();
      project = await ui.openSample();
      await ui.showConversation();
    });

    await step("a CLI that reports tools is stopped before it says anything", async () => {
      await fresh("[simulate: tools] Hello.");
      const failed = await ui.lastRun(project.id, "failed");
      assert.match(failed.message, /did not turn its tools off, so Nagi stopped it/);
      await until(() => !alive(run.agent("run").at(-1).pid), "the process to end");
      assert.equal(await ui.messages().getByText("THIS SHOULD NEVER BE SHOWN").count(), 0);
    });

    await step("noise between the lines is ignored", async () => {
      await fresh("[simulate: garbage] Hello.");
      await ui.lastRun(project.id);
      assert.equal(await ui.messages().getByText("this is not JSON").count(), 0);
    });

    await step("a crash and a signed-out agent say so", async () => {
      await fresh("[simulate: fail] Hello.");
      await ui.lastRun(project.id, "failed");
      await ui.messages().getByText("Stopped with a problem").waitFor();
      await fresh("[simulate: signed out] Hello.");
      assert.match((await ui.lastRun(project.id, "failed")).message, /Please log in/);
    });

    await step("a killed app comes back with drafts, and nothing runs again", async () => {
      const waiting = run.agent("waiting").length;
      await fresh("[simulate: wait] Tidy the harbour page.", "Build");
      await until(() => run.agent("waiting").length > waiting, "the busy agent", 30_000);
      const busy = run.agent("run").at(-1);
      await ui.box("Build").fill("Unsent when it crashed");
      await until(
        async () => (await ui.thread(project.id)).draft.text === "Unsent when it crashed",
        "the draft to save itself",
      );
      const started = run.agent("run").length;
      await run.kill();
      await until(() => !alive(busy.pid), "the agent to end with the app");
      await run.start();
      await ui.openProject(project.name);
      await ui.showConversation();
      const content = await ui.thread(project.id);
      const last = content.runs.at(-1);
      assert.equal(last.state, "interrupted");
      assert.equal(last.message, "Nagi closed while this was running.");
      assert.equal(last.review, "open");
      assert.equal(content.draft.text, "Unsent when it crashed");
      await ui.proposal().waitFor();
      // Time for anything that would start by itself to do so.
      await sleep(1_500);
      assert.equal(run.agent("run").length, started);
      assert.equal(git(project.path, "status", "--porcelain"), "");
    });
  },
  { inOrder: false },
);
