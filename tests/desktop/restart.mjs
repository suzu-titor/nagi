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

    /** Starts a run that stays busy, and returns the processes it started. */
    const busyRun = async () => {
      const waiting = run.agent("waiting").length;
      await fresh("[simulate: wait] Tidy the harbour page.", "Build");
      await until(() => run.agent("waiting").length > waiting, "the busy agent", 30_000);
      const started = run.agent("run").at(-1);
      const pids = [started.pid, started.parent, run.agent("bridge").at(-1).pid];
      assert.ok(pids.every(alive), "the agent, its launcher and the approval bridge are running");
      return pids;
    };
    const clean = () => assert.equal(git(project.path, "status", "--porcelain"), "");

    await step("a refused permission changes nothing", async () => {
      await fresh("Add a line to the harbour page.", "Build");
      await ui.button("Don't allow").click({ timeout: 30_000 });
      const done = await ui.lastRun(project.id);
      assert.equal(done.review, "none");
      assert.equal(run.agent("decision").at(-1).behavior, "deny");
      await ui.messages().getByText("No files were changed").waitFor();
      clean();
      assert.equal(run.workingCopies().length, 0);
    });

    await step("a run can be stopped, and leaves the project alone", async () => {
      const pids = await busyRun();
      await ui.stop().click();
      const cancelled = await ui.lastRun(project.id, "cancelled");
      await until(() => !pids.some(alive), "the agent's processes to end");
      await ui.send().waitFor();
      assert.equal(cancelled.review, "open");
      clean();
      await ui.button("Discard changes").click();
      await until(() => run.workingCopies().length === 0, "the working copy to go");
    });

    await step("a killed app comes back with drafts, and nothing runs again", async () => {
      const note = await run.app.invoke("note_create", {
        workspaceId: project.id,
        notebookId: null,
        title: "Before",
        body: "one",
        sources: [],
      });
      await ui.showNotebook();
      await ui.openNote("Before");
      await ui.noteTitle().fill("Typed just before the crash");
      const notes = () =>
        run.app.invoke("note_list", { workspaceId: project.id, notebookId: null });
      await until(
        async () => (await notes()).some((n) => n.title === "Typed just before the crash"),
        "the note to save itself",
      );
      const pids = await busyRun();
      // It was made beside a page, so building is chosen for each message.
      await ui.modeChoice("Build").click();
      await ui.box("Build").fill("Unsent when it crashed");
      await until(
        async () => (await ui.thread(project.id)).draft.text === "Unsent when it crashed",
        "the draft to save itself",
      );
      const started = run.agent("run").length;
      await run.kill();
      await until(() => !pids.some(alive), "the agent's processes to end with the app");
      await run.start();
      await ui.openProject(project.name);
      await ui.showConversation();
      const content = await ui.thread(project.id);
      const last = content.runs.at(-1);
      assert.equal(last.state, "interrupted");
      assert.equal(last.message, "Nagi closed while this was running.");
      assert.equal(last.review, "open");
      assert.equal(content.draft.text, "Unsent when it crashed");
      const kept = (await notes()).find((n) => n.id === note.id);
      assert.equal(kept.title, "Typed just before the crash");
      await ui.proposal().waitFor();
      // Time for anything that would start by itself to do so.
      await sleep(1_500);
      assert.equal(run.agent("run").length, started);
      assert.equal(git(project.path, "status", "--porcelain"), "");
      await ui.button("Discard changes").click();
    });

    await step("what was settled, archived, pinned or not read is so after a restart", async () => {
      const title = {
        settled: "Say what a sill is.",
        archived: "Say what a pier is.",
        pinned: "[simulate: question] Tidy the footer.",
        unread: "Say what a tide is.",
      };
      for (const text of Object.values(title)) {
        await fresh(text, text.includes("footer") ? "Build" : "Ask");
        const done = await ui.lastRun(project.id);
        const list = () => run.app.invoke("thread_list", { workspaceId: project.id });
        await until(
          async () => (await list()).find((t) => t.id === done.threadId)?.unread === false,
          "a reply that ended on screen to count as read",
        );
      }
      await ui.command("switch to build");
      // They were asked beside a page, so Build has them under All. A question is never hidden.
      await ui.railRow(title.pinned).waitFor();
      assert.equal(await ui.railRow(title.settled).count(), 0);
      await ui.railShow("All");
      assert.match(await ui.railSays(title.pinned), /^From Browse, Has a question, /);
      await ui.railDo(title.settled, "Settle");
      await ui.railDo(title.archived, "Archive");
      await ui.railDo(title.pinned, "Favorite");
      await ui.railDo(title.unread, "Mark as unread");
      await until(async () => /Not read yet/.test(await ui.railSays(title.unread)), "unread");
      await run.shot("rail before the restart");
      await run.kill();
      await run.start();
      await ui.openProject(project.name);
      if (!(await ui.rail().isVisible())) await ui.command("switch to build");
      await ui.railRow(title.pinned).waitFor();
      assert.match(await ui.railSays(title.pinned), /^From Browse, Has a question, Favorite, /);
      assert.match(await ui.railSays(title.unread), /Not read yet/);
      await ui.railRow(title.unread).click();
      await until(async () => !/Not read/.test(await ui.railSays(title.unread)), "it to be read");
      assert.equal(await ui.railRow(title.settled).count(), 0);
      assert.equal(await ui.railRow(title.archived).count(), 0);

      const search = ui.page().getByLabel("Search conversations");
      await search.fill("pier");
      const archived = ui.page().getByRole("list", { name: "Archived conversations" });
      await ui.railRow(title.archived, archived).waitFor();
      await run.shot("search finds an archived one");
      // Words of the reply, which no title has.
      await search.fill("contact no provider");
      await ui.railRow(title.archived, archived).waitFor();
      await search.fill("");

      await ui
        .page()
        .getByRole("button", { name: /^Settled/ })
        .click();
      await ui.railRow(title.settled).click();
      await ui.button("Restore").waitFor();
      // Writing in a settled conversation is enough to bring it back.
      await ui.say("And how deep is it?", "Ask");
      const here = ui.page().getByRole("list", { name: `Conversations in ${project.name}` });
      await ui.railRow(title.settled, here).waitFor();
      await run.shot("a new message reopened it");
    });
  },
  { inOrder: false },
);
