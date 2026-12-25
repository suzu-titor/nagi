// Browse, Research and Build each have conversations of their own. The first steps are the
// story this was made for. The assistant is SIMULATED.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { git, PASSAGE } from "./suite.mjs";
import { noProblems } from "./ui.mjs";

const ASKED = "When can a deep boat cross?";
const BUILT = "Say what a quay is for.";
const RESEARCHED = "Say what a gauge is for.";

part("modes", async ({ run, docs, ui, step }) => {
  let project;
  const page = () => ui.page();
  const button = (name, within) => ui.button(name, within);
  const list = () => run.app.invoke("thread_list", { workspaceId: project.id });
  const named = async (title) => (await list()).find((t) => t.title === title);
  const mark = (title, from) => ui.railRow(title).getByTitle(`From ${from}`);
  const heading = (title) => page().getByRole("heading", { name: title, exact: true });
  const mode = () =>
    page()
      .getByRole("radiogroup", { name: "What this message does" })
      .getByRole("radio", { checked: true })
      .textContent();
  /** Shows the mode, and whether the conversation in it is the expected one. */
  const goes = async (name) => {
    await ui.layout(name).click();
    await until(
      async () => (await ui.layout(name).getAttribute("aria-checked")) === "true",
      `${name} to be shown`,
    );
  };

  await step("a question beside a page is not in Build's list", async () => {
    await run.start();
    project = await ui.openSample();
    await ui.go(docs.guide);
    await ui.showConversation();
    await ui.addPage();
    await ui.say(ASKED);
    const done = await ui.lastRun(project.id);
    assert.ok((await ui.prompt(done)).includes(PASSAGE));
    assert.equal((await named(ASKED)).origin, "browse");
    await goes("Build");
    // Build has none of its own yet, so it starts with an empty one.
    await ui.box("Build").waitFor();
    assert.equal(await ui.messages().getByRole("article").count(), 0);
    assert.equal(await ui.railRow(ASKED).count(), 0);
    await run.shot("Build without the question");
  });

  await step("it is under All with the sign of Browse", async () => {
    await ui.railShow("All");
    await mark(ASKED, "Browse").waitFor();
    assert.match(await ui.railSays(ASKED), /^From Browse, /);
    await run.shot("All with the sign of Browse");
  });

  await step("opened in Build it cannot build by itself", async () => {
    await ui.railRow(ASKED).click();
    await heading(ASKED).waitFor();
    assert.equal((await mode()).trim(), "Ask");
    const before = run.agent("run").length;
    await ui.box("Ask").fill("And at low water?");
    await ui.send().click();
    await until(() => run.agent("run").length > before, "the question to start");
    assert.equal(run.agent("run").at(-1).mode, "ask");
    assert.equal(run.workingCopies().length, 0);
    assert.equal(git(project.path, "status", "--porcelain"), "");
    assert.equal((await named(ASKED)).origin, "browse", "a message does not move it");
    await until(async () => (await named(ASKED)).state === "done", "the answer");
    // Choosing Build is for one message. After it the next one is a question again.
    await ui.say("Add a line to the harbour page.", "Build");
    await button("Allow once").click({ timeout: 30_000 });
    await until(async () => (await named(ASKED)).reviewOpen, "the proposed changes");
    assert.equal((await mode()).trim(), "Ask");
    await button("Discard changes").click();
    await until(() => run.workingCopies().length === 0, "the copy to go");
  });

  await step("every mode comes back to its own conversation", async () => {
    await button("New conversation", ui.rail()).click();
    await ui.say(BUILT);
    await ui.lastRun(project.id);
    await goes("Research");
    await ui.showConversation();
    await ui.say(RESEARCHED);
    await ui.lastRun(project.id);
    await ui.box().fill("Not sent yet");
    await goes("Build");
    await heading(BUILT).waitFor();
    assert.equal(await ui.box("Ask").inputValue(), "");
    await goes("Browse");
    await heading(ASKED).waitFor();
    await goes("Research");
    await heading(RESEARCHED).waitFor();
    assert.equal(await ui.box().inputValue(), "Not sent yet");
    const origins = (await list()).map((t) => [t.title, t.origin]).sort();
    const expected = [
      [ASKED, "browse"],
      [BUILT, "build"],
      [RESEARCHED, "research"],
    ];
    assert.deepEqual(origins, expected.sort());
  });

  await step("and does so after a restart, with Build's filter as it was", async () => {
    await goes("Build");
    await ui.railShow("Research");
    await ui.railRow(RESEARCHED).waitFor();
    await ui.railRow(BUILT).waitFor({ state: "detached" });
    const started = run.agent("run").length;
    assert.equal(await run.close(), 0);
    await run.start();
    await ui.openProject(project.name);
    await heading(BUILT).waitFor();
    await button("Show: Research").waitFor();
    await ui.railRow(RESEARCHED).waitFor();
    await goes("Browse");
    await heading(ASKED).waitFor();
    await goes("Research");
    // The home of Research always starts without a panel beside it.
    await ui.showConversation();
    await heading(RESEARCHED).waitFor();
    await until(async () => (await ui.box().inputValue()) === "Not sent yet", "the draft");
    assert.equal(run.agent("run").length, started, "nothing runs by itself");
    await goes("Build");
    await ui.railShow("This mode");
  });

  await step("the name in the Ask panel leads to the others", async () => {
    await goes("Browse");
    await button(ASKED).click();
    const small = page().getByRole("dialog", { name: "Conversations" });
    await ui.railRow(ASKED, small).waitFor();
    assert.equal(await ui.railRow(BUILT, small).count(), 0);
    await run.shot("the list under the name");
    await small.getByRole("textbox", { name: "Search all conversations" }).fill("quay");
    await ui.railRow(BUILT, small).getByTitle("From Build").waitFor();
    await page().keyboard.press("Escape");
    await page().keyboard.press("Escape");
    await small.waitFor({ state: "detached" });
  });

  await step("a copy has the messages, says where it is from and starts nothing", async () => {
    const started = run.agent("run").length;
    const from = await named(ASKED);
    await ui.talkDo("Copy to…", "Research");
    await button("Open").click();
    await ui.messages().getByText("Copied from").waitFor();
    await run.shot("a copy in Research");
    const all = (await list()).filter((t) => t.title === ASKED);
    assert.deepEqual(all.map((t) => t.origin).sort(), ["browse", "research"]);
    const copy = all.find((t) => t.id !== from.id);
    const open = (id) => run.app.invoke("thread_open", { workspaceId: project.id, threadId: id });
    const texts = async (id) => (await open(id)).runs.map((r) => r.text);
    assert.deepEqual(await texts(copy.id), await texts(from.id));
    assert.equal(run.agent("run").length, started);
    await button(ASKED, ui.messages()).click();
    await ui.messages().getByText("Copied from").waitFor({ state: "detached" });
    await run.app.invoke("thread_delete", { threadId: copy.id });
  });

  await step("moving is said and can be undone", async () => {
    await goes("Browse");
    await heading(ASKED).waitFor();
    await ui.talkDo("Move to…", "Build");
    await page().getByText("Moved to Build").waitFor();
    assert.equal((await named(ASKED)).origin, "build");
    await button("Undo").click();
    await until(async () => (await named(ASKED)).origin === "browse", "it to be back");
  });

  await step("a conversation becomes a research without reading its pages again", async () => {
    const asked = docs.asked.length;
    await ui.talkDo("Start research from this…");
    const dialog = page().getByRole("dialog", { name: "Start research from this" });
    await dialog.getByText("Crossing the harbour sill").waitFor();
    assert.deepEqual(await run.app.invoke("research_list", { workspaceId: project.id }), []);
    await run.shot("what a research would keep");
    await button("Start research", dialog).click();
    await dialog.waitFor({ state: "detached" });
    const [made] = await run.app.invoke("research_list", { workspaceId: project.id });
    assert.equal(made.question, ASKED);
    assert.equal(made.threadId, (await named(ASKED)).id);
    const kept = { workspaceId: project.id, researchId: made.id };
    const sources = await run.app.invoke("research_source_list", kept);
    assert.deepEqual(
      sources.map((s) => s.url),
      [docs.guide],
    );
    assert.equal(docs.asked.length, asked, "no page was fetched");
    await button(ASKED, page().getByRole("complementary", { name: "Ask Nagi" })).waitFor();
    await run.shot("the research it became");
  });

  await step("a research becomes a Build task that is not sent", async () => {
    const started = run.agent("run").length;
    const before = (await list()).length;
    const earlier = (await ui.thread(project.id, "build"))?.thread.id;
    await ui.talkDo("Make a Build task");
    await ui.box("Build").waitFor();
    await ui
      .context()
      .getByText(/^Brief: /)
      .waitFor();
    assert.equal(run.agent("run").length, started);
    await until(async () => (await list()).length === before + 1, "a conversation of its own");
    const made = await until(async () => {
      const open = await ui.thread(project.id, "build");
      return open && open.thread.id !== earlier && open;
    }, "Build's new conversation to be saved");
    assert.equal(made.thread.origin, "build");
    assert.equal(made.runs.length, 0);
    const brief = await until(
      async () => (await ui.thread(project.id, "build")).draft.attachments[0],
      "the brief to be saved",
    );
    assert.ok(brief.content.includes(ASKED));
    assert.ok(brief.sources.some((s) => s.url === docs.guide));
    await run.shot("a task from a research");
    // Build's earlier conversation is as it was.
    await ui.railRow(BUILT).waitFor();
    assert.equal((await named(BUILT)).state, "done");
  });

  await step("something that waits in another mode is seen from here", async () => {
    await goes("Browse");
    await ui.newConversation();
    await ui.say("[simulate: question] Which gauge is right?", "Build");
    await ui.lastRun(project.id);
    await goes("Build");
    await ui.railRow("[simulate: question] Which gauge is right?").waitFor();
    await ui
      .rail()
      .getByRole("radio", { name: /^Browse.*Needs you/ })
      .waitFor();
    await run.shot("Browse needs the person");
    noProblems(run);
  });
});
