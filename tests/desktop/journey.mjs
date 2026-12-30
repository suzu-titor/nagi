// The acceptance journey in one sitting: read, ask, keep, hand to Build, let a
// lead delegate, review, come back and restart. The assistant is SIMULATED, so
// this says nothing about whether a real provider works.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { git, PASSAGE } from "./suite.mjs";

const DRAFT = "Next, sort the list.";

part("journey", async ({ run, docs, ui, step }) => {
  let project;
  let web;

  await step("a sample project and a long article open", async () => {
    await run.start();
    project = await ui.openSample();
    web = await ui.go(docs.guide);
  });

  await step("the page cannot reach native commands", async () => {
    const answer = await web.evaluate(async (workspaceId) => {
      const tauri = window.__TAURI_INTERNALS__;
      if (!tauri?.invoke) return "no bridge";
      const late = new Promise((done) => setTimeout(() => done("no answer"), 2_000));
      const tried = Promise.all([
        tauri.invoke("note_list", { workspaceId, notebookId: null }),
        tauri.invoke("note_create", {
          workspaceId,
          notebookId: null,
          title: "from a page",
          body: "",
          sources: [],
        }),
      ]).then(
        () => "reached",
        () => "refused",
      );
      return Promise.race([tried, late]);
    }, project.id);
    assert.notEqual(answer, "reached");
    const notes = await run.app.invoke("note_list", { workspaceId: project.id, notebookId: null });
    assert.ok(!notes.some((n) => n.title === "from a page"));
  });

  await step("Ctrl+K summarises the page beside it, showing what is sent", async () => {
    await ui.command("summarize this page");
    await ui.pageAdded().getByText("Crossing the harbour sill").waitFor();
    if ((await ui.messages().getByRole("article").count()) === 0) {
      await ui.send().click();
    }
    const done = await ui.lastRun(project.id);
    assert.ok((await ui.prompt(done)).includes(PASSAGE));
    await ui.marker(1).waitFor();
    await run.shot("summary beside the article");
  });

  await step("a selected paragraph continues the same conversation", async () => {
    await web.evaluate(() => getSelection().selectAllChildren(document.getElementById("passage")));
    const first = (await ui.thread(project.id)).thread.id;
    await ui.addPage("Selected text on the page");
    await ui.say("[simulate: slow] How does that change the plan?");
    await ui.stop().waitFor();
    await web.evaluate(() => scrollTo(0, 1200));
    run.open("slow");
    const done = await ui.lastRun(project.id);
    assert.equal(done.threadId, first);
    assert.equal(await web.evaluate(() => scrollY), 1200, "reading is not interrupted");
  });

  let note;
  await step("the reply is saved to the notebook with its source", async () => {
    await ui.button("Save to notebook", ui.messages()).last().click();
    await ui.confirmSave();
    note = await until(async () => {
      const notes = await run.app.invoke("note_list", {
        workspaceId: project.id,
        notebookId: null,
      });
      return notes.find((n) => n.sources.length > 0);
    }, "a note with a source");
    assert.equal(note.sources[0].url, docs.guide);
    assert.ok(note.body.includes(`[^${note.sources[0].id}]`));
    await run.shot("saved to notebook");
  });

  await step("Build from this shows what goes along and runs nothing", async () => {
    const runs = run.agent("run").length;
    await ui.button("Build from this", ui.messages()).last().click();
    const sheet = ui.page().getByRole("dialog", { name: "Start a build" });
    await sheet.locator(".ho-item").waitFor();
    assert.equal(run.agent("run").length, runs);
    assert.equal(run.workingCopies().length, 0);
    await run.shot("what goes along with a build");
    await sheet.getByRole("button", { name: "Cancel" }).click();
    await ui.layout("Build").click();
    await ui.box("Build").waitFor();
  });

  await step("the lead delegates two helpers that run at once", async () => {
    await ui.say("[simulate: delegate] Implement the change and delegate tests.", "Build");
    await ui.conversation().getByRole("region", { name: "2 helpers" }).waitFor();
    const done = await ui.lastRun(project.id);
    assert.equal(done.review, "open", done.message);
    const at = (event, name) => run.agent(event).find((e) => e.name === name).at;
    assert.ok(at("helper-start", "alpha") <= at("helper-end", "beta"));
    assert.ok(at("helper-start", "beta") <= at("helper-end", "alpha"));
    assert.deepEqual(run.agent("lead-files")[0].files.sort(), [
      "helper-alpha.txt",
      "helper-beta.txt",
    ]);
    assert.ok(run.agent("helper-delegate").every((e) => e.refused));
    assert.equal(git(project.path, "status", "--porcelain"), "");
    const answer = ui.messages().getByText("both helpers reported");
    await until(
      () =>
        answer.last().evaluate((el) => {
          const [text, view] = [el, el.closest(".cv-scroll")].map((e) => e.getBoundingClientRect());
          return text.top >= view.top && text.top < view.bottom;
        }),
      "the answer to stay in view above its changes",
    );
    await run.shot("helpers");
  });

  await step("selected changes are accepted and the rest left out", async () => {
    const proposal = ui.proposal();
    await proposal.getByRole("checkbox", { name: "Include helper-beta.txt" }).uncheck();
    await ui.button("Add 2 files to project", proposal).click();
    await until(() => git(project.path, "status", "--porcelain") !== "", "the accepted files");
    assert.deepEqual(git(project.path, "status", "--porcelain").trim().split("\n").sort(), [
      "?? helper-alpha.txt",
      "M index.html",
    ]);
    assert.match(readFileSync(join(project.path, "index.html"), "utf8"), /SIMULATED AGENT EDIT/);
  });

  await step("returning to the article finds the same place", async () => {
    await ui.layout("Browse").click();
    const page = await run.app.page((p) => p.url() === docs.guide, "the article");
    await until(async () => (await page.evaluate(() => scrollY)) === 1200, "the reading position");
  });

  await step("a restart restores the conversation and draft and reruns nothing", async () => {
    await ui.showConversation();
    // Browse has its own conversation, and Build's is still where it was.
    await ui.box("Ask").fill(DRAFT);
    const before = await ui.thread(project.id, "browse");
    const built = await ui.thread(project.id, "build");
    assert.notEqual(before.thread.id, built.thread.id);
    assert.deepEqual([before.thread.origin, built.thread.origin], ["browse", "build"]);
    const started = run.agent("run").length;
    assert.equal(await run.close(), 0);
    await run.start();
    await ui.openProject(project.name);
    await ui.showConversation();
    await until(async () => (await ui.box("Ask").inputValue()) === DRAFT, "the draft");
    const after_ = await ui.thread(project.id, "browse");
    const kept = (talk) => talk.runs.map((r) => [r.id, r.state, r.review]);
    assert.deepEqual(kept(after_), kept(before));
    assert.deepEqual(kept(await ui.thread(project.id, "build")), kept(built));
    assert.equal(run.agent("run").length, started);
    await run.shot("restored");
  });

  await step("a second project sees none of it", async () => {
    const path = run.folder("other project");
    const { id: workspaceId } = await run.app.invoke("workspace_open_folder", { path });
    await ui.openProject("other project");
    const notes = await run.app.invoke("note_list", { workspaceId, notebookId: null });
    assert.deepEqual(notes, []);
    assert.deepEqual(await run.app.invoke("thread_list", { workspaceId }), []);
    const tabs = await run.app.invoke("tab_list", { workspaceId });
    assert.ok(!tabs.some((tab) => tab.url === docs.guide));
    assert.equal(await ui.page().getByText("Crossing the harbour sill").count(), 0);
  });
});
