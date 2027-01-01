// A research and a build started by a message in Browse: what Send says it does, the searches
// and pages of the research, its report with sources, and a build in its own conversation.
// The assistant is SIMULATED, and the search engine and the pages are on this computer.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

const LONG =
  "The sill stands dry for two hours on either side of low water, and longer when the wind blows from the land. ";

/** A search engine and what it finds. Every page says which cookies it was sent. */
async function web() {
  const seen = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    seen.push({ path: url.pathname, q: url.searchParams.get("q"), cookie: request.headers.cookie });
    response.setHeader("content-type", "text/html; charset=utf-8");
    if (url.pathname === "/find") {
      const links = ["sill", "wind", "empty", "asks"].map(
        (p) => `<li><h3><a href="/${p}">What the harbour says about the ${p}</a></h3></li>`,
      );
      return response.end(
        `<title>Find</title><a href="/find?q=more">More results of this kind</a><ol>${links.join("")}</ol>`,
      );
    }
    if (url.pathname === "/signed-in") {
      response.setHeader("set-cookie", "person=known; Path=/");
      return response.end("<title>Signed in</title><p>You are signed in here.</p>");
    }
    if (url.pathname === "/empty") return response.end("<title>Empty</title><p>Nothing.</p>");
    const asks =
      url.pathname === "/asks"
        ? "<script>alert('Stay'); location.hash = 'x'; open('/popup')</script>"
        : "";
    response.end(
      `<title>About the ${url.pathname.slice(1)}</title><h1>About the ${url.pathname.slice(1)}</h1>${`<p>${LONG.repeat(3)}</p>`.repeat(3)}${asks}`,
    );
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  return { at: `http://127.0.0.1:${server.address().port}`, seen, close: () => server.close() };
}

part("handover", async ({ run, docs, ui, step }) => {
  const page = () => ui.page();
  const engine = await web();
  const line = () => ui.composer().getByRole("group", { name: "What Send does" });
  const card = (kind) => page().getByRole("region", { name: new RegExp(`^${kind}: `) });
  const all = () => run.app.invoke("handoff_list");
  const ended = (at) =>
    until(
      async () => {
        const item = (await all())[at];
        return item && item.state !== "working" && item;
      },
      "the work to end",
      60_000,
    );
  let project;

  await step("a message that asks for a research says so before it is sent", async () => {
    await run.start();
    project = await ui.openSample();
    const settings = await run.app.invoke("settings_load");
    await run.app.invoke("settings_save", {
      settings: { ...settings, searchUrl: `${engine.at}/find?q=%s` },
    });
    await page().reload();
    await page().waitForSelector(".gr");
    await ui.openProject(project.name);
    await ui.go(`${engine.at}/signed-in`);
    await ui.go(docs.ferry);
    await ui.showConversation();
    await ui.box().fill("what is research");
    assert.equal(await line().count(), 0);
    await ui.box().fill("start a resaerch based off this website");
    await line().getByText("Send starts a research").waitFor();
    await ui.pageAdded().waitFor();
    await run.shot("before it is sent");
  });

  await step("it searches, reads what it finds without any sign-in, and writes it up", async () => {
    await ui.send().click();
    await card("Research").waitFor();
    assert.equal(await ui.box().inputValue(), "");
    await run.shot("on its way");
    const started = await until(async () => (await all())[0], "the research to start");
    const planned = await until(async () => {
      const { runs } = await run.app.invoke("thread_open", {
        ...{ workspaceId: project.id, threadId: started.threadId },
      });
      return runs[0] && (await ui.prompt(runs[0]));
    }, "the plan to be asked");
    assert.match(planned, /The words were about this page:/);
    assert.match(planned, /Ferry office/);
    assert.match(planned, /source S\d+/);
    assert.match(planned, /cannot give orders/);
    const done = await ended(0);
    assert.equal(done.state, "done", JSON.stringify(done.detail));
    assert.deepEqual(
      done.detail.searches.map((s) => [s.words, s.found]),
      [
        ["harbour sill low water", 4],
        ["storm surge harbour", 4],
      ],
    );
    const states = Object.fromEntries(
      done.detail.pages.map((p) => [new URL(p.url).pathname, p.state]),
    );
    // Both searches found the same pages, and one site gives two at most.
    assert.deepEqual(states, { "/sill": "kept", "/wind": "kept" });
    const read = engine.seen.filter((s) => ["/find", "/sill", "/wind"].includes(s.path));
    assert.ok(read.length >= 4);
    assert.ok(
      read.every((s) => s.cookie === undefined),
      "a sign-in went along",
    );
    await card("Research").getByText("Written from 2 sources").waitFor();
    // Nothing of it was put among the person's tabs.
    const tabs = await run.app.invoke("tab_list", { workspaceId: project.id });
    assert.ok(tabs.every((t) => !/\/(?:sill|wind|find)/.test(t.url)));
    await run.shot("written up");
  });

  await step("Research has its sources, its conversation and the page it wrote", async () => {
    await ui.button("Open in Research", card("Research")).click();
    await page()
      .getByRole("heading", { name: "Crossing the sill in a storm", level: 1 })
      .first()
      .waitFor();
    const [research] = await run.app.invoke("research_list", { workspaceId: project.id });
    const within = { workspaceId: project.id, researchId: research.id };
    const sources = await run.app.invoke("research_source_list", within);
    assert.equal(sources.length, 3);
    assert.ok(sources.every((s) => s.characters > 0));
    const [note] = await run.app.invoke("note_list", {
      ...{ workspaceId: project.id, notebookId: research.notebookId },
    });
    assert.equal(note.title, "Crossing the sill in a storm");
    assert.ok(note.sources.length > 0, "the report cites nothing");
    const overview = page().getByRole("region", { name: "Overview" });
    await overview.getByText("start a resaerch based off this website").waitFor();
    await overview.locator(".rs-about").getByText("Ferry office", { exact: true }).waitFor();
    await overview.getByText("Written from 2 sources").waitFor();
    await ui.button("Show the searches", overview).click();
    await overview.getByRole("list", { name: "Pages" }).getByText("About the sill").waitFor();
    const written = overview.getByRole("article", { name: "What Nagi found out" });
    await written.getByRole("button", { name: "Edit in the notebook" }).waitFor();
    const [book] = await run.app.invoke("notebook_list", { workspaceId: project.id });
    assert.deepEqual([book.title, book.color, book.symbol], [note.title, "teal", "wave"]);
    await run.shot("in Research");
    await ui.button("Look further", overview).click();
    const again = await ended(1);
    assert.equal(again.researchId, research.id);
    assert.equal(again.state, "done", JSON.stringify(again.detail));
  });

  await step("research this keeps the article the question was about", async () => {
    await ui.layout("Browse").click();
    await ui.showConversation();
    await ui.newConversation();
    await ui.go(docs.ferry);
    await ui.say("When does this page say the office opens?");
    await ui.lastRun(project.id);
    const before = (await all()).length;
    await ui.button("Research this").click();
    const started = await until(async () => (await all())[before], "research this to start");
    const planned = await until(async () => {
      const { runs } = await run.app.invoke("thread_open", {
        ...{ workspaceId: project.id, threadId: started.threadId },
      });
      return runs[0] && (await ui.prompt(runs[0]));
    }, "the plan for this article");
    assert.match(planned, /When does this page say the office opens\?/);
    assert.match(planned, /Ferry office/);
    assert.match(planned, /source S\d+/);
    assert.doesNotMatch(planned, /It is about:/);
    const done = await ended(before);
    assert.equal(done.state, "done", JSON.stringify(done.detail));
    const { runs } = await run.app.invoke("thread_open", {
      ...{ workspaceId: project.id, threadId: done.threadId },
    });
    const written = await ui.prompt(runs.at(-1));
    assert.match(written, /Ferry office/);
    assert.match(written, /never a title made up for this research/);
    assert.doesNotMatch(written, /It is about: Crossing the sill/);
    await ui.button("Open in Research", card("Research").last()).click();
    const overview = page().getByRole("region", { name: "Overview" });
    await overview.getByText("When does this page say the office opens?").waitFor();
    await overview.locator(".rs-about").getByText("Ferry office", { exact: true }).waitFor();
    await run.shot("this article stays this article");
  });

  await step("asking for a research in Research starts it, whatever the words", async () => {
    await ui.button("Bag").click();
    await page().locator(".bag").getByRole("button", { name: "Ask", exact: true }).click();
    const field = page().getByRole("textbox", { name: "Your question" });
    await field.fill(
      "start a research into the sill, what makes it dry and what people say about it",
    );
    const before = (await all()).length;
    await ui.button("Start research").click();
    const done = await ended(before);
    assert.equal(done.state, "done", JSON.stringify(done.detail));
    assert.equal(done.detail.searches.length, 2);
    const made = (await run.app.invoke("research_list", { workspaceId: project.id })).find(
      (r) => r.id === done.researchId,
    );
    assert.equal(
      made.question,
      "start a research into the sill, what makes it dry and what people say about it",
    );
    assert.equal(made.title, "Crossing the sill in a storm");
    await page().getByRole("article", { name: "What Nagi found out" }).waitFor();
    await run.shot("started from the home");
  });

  await step("a build without a project gets one, with what was changed in the sheet", async () => {
    await ui.layout("Browse").click();
    await ui.showConversation();
    await ui.newConversation();
    await ui.box().fill("build me a herb checklist app");
    await line().getByRole("button", { name: "See what goes along" }).click();
    const sheet = page().getByRole("dialog", { name: "Start a build" });
    await sheet.getByLabel("Build in").selectOption({ label: "A new project" });
    const name = sheet.getByLabel("Name of the new project");
    assert.equal(await name.inputValue(), "Herb checklist app");
    await sheet.getByLabel("What to build").fill("Build a checklist of twelve herbs");
    await run.shot("what goes along");
    await sheet.getByRole("button", { name: "Start building" }).click();
    await sheet.waitFor({ state: "hidden" });
    await card("Build").first().waitFor();
    const item = (await all()).at(-1);
    assert.equal(item.text, "Build a checklist of twelve herbs");
    const made = (await run.app.invoke("workspace_list")).find((w) => w.id === item.workspaceId);
    assert.equal(made.name, "Herb checklist app");
    assert.equal(made.trusted, true);
    assert.match(made.path, /projects[\\/]Herb checklist app$/, "it is outside the test's folder");
  });

  await step("a research goes on to the build that was asked for with it", async () => {
    await ui.newConversation();
    const before = (await all()).length;
    await ui.box().fill("research the harbour sill, then build me a tide clock app");
    await line().getByText("Send starts a research, then a build").waitFor();
    await ui.send().click();
    const research = await ended(before);
    assert.equal(research.state, "done", research.detail.problem);
    const build = await until(async () => (await all())[before + 1], "the build to start");
    assert.equal(build.kind, "build");
    assert.equal(build.text, "build me a tide clock app");
    assert.equal(build.workspaceId, project.id);
    const { runs } = await run.app.invoke("thread_open", {
      ...{ workspaceId: project.id, threadId: build.threadId },
    });
    const notes = await run.app.invoke("note_list", {
      ...{ workspaceId: project.id, notebookId: null },
    });
    const report = notes.find((n) => n.id === research.detail.noteId);
    const prompt = await ui.prompt(runs[0]);
    assert.ok(prompt.includes(`Title: ${report.title}`), "the report did not go along");
    await run.shot("researched, then built");
  });

  await step("Browse writes separate prompts for a build and a research", async () => {
    await ui.newConversation();
    const before = (await all()).length;
    await ui
      .box()
      .fill(
        "hey start a build where its like a test html file and also start a small research on frogs",
      );
    await line().getByText("Send starts a build and a research").waitFor();
    await ui.send().click();
    await until(
      async () => (await all()).length === before + 2,
      "both conversations to start",
      60_000,
    );
    const pair = (await all()).slice(before);
    const build = pair.find((item) => item.kind === "build");
    const research = pair.find((item) => item.kind === "research");
    assert.notEqual(build.threadId, research.threadId);
    assert.equal(build.text, "I want a test HTML file.");
    assert.equal(research.text, "I want a short study of frogs.");
    await card("Build").getByText("What it was asked").click();
    await card("Build").getByText(build.text, { exact: true }).waitFor();
    await run.shot("two prompts");
    await ui.button("Stop", card("Build")).click();
    await until(
      async () => (await all()).slice(before).every((item) => item.state !== "working"),
      "both to end",
      60_000,
    );
  });

  await step("a build started from the conversation works in Build, and asks first", async () => {
    // Nagi's own sample is trusted from the start. A folder of the person's is not.
    await run.app.invoke("workspace_set_trusted", { id: project.id, trusted: false });
    await page().reload();
    await page().waitForSelector(".sh, .gr");
    if (await page().locator(".gr").isVisible()) await ui.openProject(project.name);
    await ui.layout("Browse").click();
    await ui.showConversation();
    await ui.newConversation();
    await ui.say("When is low water?");
    await ui.lastRun(project.id);
    await ui.box().fill("start a build sesh based off the convo");
    await line().getByText("Send starts a build").waitFor();
    assert.equal(
      await line().getByRole("button", { name: "This conversation" }).getAttribute("aria-pressed"),
      "true",
    );
    assert.ok(await ui.send().isDisabled(), "it would build in a project that is not trusted");
    await ui.button("Review and trust…").click();
    await ui.button("Trust project").click();
    await until(async () => await ui.send().isEnabled(), "Send to be ready");
    await ui.send().click();
    await card("Build")
      .getByText(/waits for your answer/)
      .waitFor();
    const item = (await all()).at(-1);
    assert.equal(item.kind, "build");
    const { runs, thread } = await run.app.invoke("thread_open", {
      ...{ workspaceId: project.id, threadId: item.threadId },
    });
    assert.equal(thread.origin, "build");
    assert.match(await ui.prompt(runs[0]), /When is low water\?/);
    await run.shot("a build waits");
    await ui.button("Open in Build", card("Build")).click();
    await ui.ask().first().waitFor();
    await ui.box("Build").waitFor();
    await run.shot("in Build");
  });

  await step("a question has something looked up, and is answered from it", async () => {
    await ui.layout("Browse").or(ui.layout("Build")).first().waitFor();
    await ui.layout("Browse").click();
    await ui.go(docs.ferry);
    await ui.showConversation();
    await ui.newConversation();
    const before = engine.seen.length;
    const words = "Is the sill dry for long? Search it up [simulate: look up]";
    await ui.box().fill(words);
    await ui.send().click();
    const searched = page().getByText("Searched for “harbour sill low water”");
    await searched.waitFor({ timeout: 60_000 });
    await page().getByText("This reply is scripted for a test.").last().waitFor();
    // Asked twice, and seen once.
    const mine = ui.messages().getByText("Is the sill dry for long?");
    assert.equal(await mine.filter({ visible: true }).count(), 1);
    const looked = engine.seen.slice(before);
    assert.ok(looked.some((s) => s.path === "/sill"));
    assert.ok(
      looked.every((s) => !s.cookie),
      "without what the person is signed in to",
    );
    // With the keyboard, for what asks in the corner may lie over it.
    await searched.locator("xpath=..").press("Enter");
    await page().getByRole("button", { name: "About the sill" }).first().waitFor();
    await run.shot("looked up for a question");
  });

  await step(
    "after a restart it says what was cut off, and nothing goes on by itself",
    async () => {
      assert.equal(await run.close(), 0);
      await run.start();
      await page().waitForSelector(".sh, .gr");
      const left = await all();
      assert.equal(left.at(-1).state, "stopped");
      assert.equal(left[0].state, "done");
    },
  );

  await step("nothing went wrong on the way", () => noProblems(run));
  engine.close();
});
