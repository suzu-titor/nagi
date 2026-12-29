// Research from an empty desk to a restart: collect three sources, highlight, ask
// across them, get a cited summary into the notebook, compare, and hand it to Build.
// The assistant is SIMULATED. Its answers say nothing about a real provider.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { crc32, deflateSync } from "node:zlib";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { OTHER, PASSAGE } from "./suite.mjs";
import { noProblems } from "./ui.mjs";

const TITLE = "Crossing at low water";
const QUESTION = "When can a boat cross the sill?";
/** A small PNG that fades from sea to sky. */
function picture(size = 64) {
  const chunk = (kind, data) => {
    const body = Buffer.concat([Buffer.from(kind), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.from([0, 0, 0, size, 0, 0, 0, size, 8, 2, 0, 0, 0]);
  const rows = Array.from({ length: size }, (_, y) => [
    0,
    ...Array.from({ length: size }, () => [90 + y, 150 + y, 190]).flat(),
  ]);
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from(rows.flat()))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

part("research", async ({ run, docs, ui, step }) => {
  let project;
  let research;
  const page = () => ui.page();
  const button = (name, within) => (within ?? page()).getByRole("button", { name }).first();
  const list = () => page().getByRole("list", { name: "Sources", exact: true });
  const row = (title) => list().getByRole("button", { name: new RegExp(`^${title}`) });
  const text = () => page().getByRole("article", { name: /^Text of/ });
  const side = (name) =>
    page()
      .getByRole("radiogroup", { name: "Show in the sidebar" })
      .getByRole("radio", { name, exact: true });
  const within = () => ({ workspaceId: project.id, researchId: research.id });
  const sources = () => run.app.invoke("research_source_list", within());
  const kept = (count) =>
    until(async () => {
      const all = await sources();
      return all.length === count && all.every((s) => s.characters > 0) && all;
    }, `${count} sources with their text`);
  const add = async (from) => {
    await button("Add a source").click();
    await ui.menu(from).click();
  };
  const pages = () =>
    run.app.invoke("note_list", { workspaceId: project.id, notebookId: research.notebookId });

  await step("an empty desk starts a research with a notebook of its own", async () => {
    await run.start();
    project = await ui.openSample();
    await ui.layout("Research").click();
    await page().getByRole("heading", { name: "What do you want to find out?" }).waitFor();
    await run.shot("empty desk");
    await button("Start with").click();
    await ui.menu("Without a question…").click();
    const dialog = page().getByRole("dialog", { name: "New research" });
    await dialog.getByLabel("Title").fill(TITLE);
    await dialog.getByRole("radio", { name: "Paper", exact: true }).click();
    await dialog.locator("input[type=file]").setInputFiles({
      ...{ name: "sill.png", mimeType: "image/png", buffer: picture() },
    });
    await button("Remove picture", dialog).waitFor();
    await button("Start research", dialog).click();
    await page().getByRole("heading", { name: TITLE, level: 1 }).waitFor();
    // Without a question Nagi looks nothing up. Written down later it is only a question.
    await button("Write down the question").click();
    const edit = page().getByRole("dialog", { name: "Edit research" });
    await edit.getByLabel("Question").fill(QUESTION);
    await button("Save changes", edit).click();
    await edit.waitFor({ state: "detached" });
    [research] = await run.app.invoke("research_list", { workspaceId: project.id });
    assert.equal(research.question, QUESTION);
    const books = await run.app.invoke("notebook_list", { workspaceId: project.id });
    const book = books.find((b) => b.id === research.notebookId);
    assert.equal(book.title, TITLE);
    assert.equal(book.texture, "paper");
    assert.ok(book.picture && !/[\\/:]/.test(book.picture), "a name and not a path");
  });

  await step("an address opens its page, and the text is kept", async () => {
    await add("Address…");
    await page().getByLabel("Web address").fill(docs.guide);
    await page().keyboard.press("Enter");
    await run.app.page((p) => p.url() === docs.guide, "the page");
    const [source] = await kept(1);
    assert.equal(source.title, "Crossing the harbour sill");
    assert.equal(source.url, docs.guide);
    await run.shot("the page beside its research");
  });

  await step("the page on screen and a file of the project join it", async () => {
    await ui.go(docs.ferry);
    await add("This page");
    await kept(2);
    await add("File from this project…");
    await button("README.md", page().getByRole("dialog")).click();
    const all = await kept(3);
    assert.deepEqual(
      all.map((s) => s.kind),
      ["page", "page", "file"],
    );
  });

  await step("a highlight with a note is made from the keyboard", async () => {
    await row("Crossing the harbour sill").click();
    await text().getByText(PASSAGE).waitFor();
    await text().focus();
    // The repeated title is left out, so the passage is the second paragraph.
    await page().keyboard.press("Alt+ArrowDown");
    await page().keyboard.press("Alt+ArrowDown");
    await page().keyboard.press("h");
    const bar = page().getByRole("toolbar", { name: "This highlight" });
    await button("Green", bar).click();
    await button("Note", bar).click();
    await page().getByLabel("Note on this highlight").fill("Ask about spring tides.");
    await run.shot("highlight with a note");
    await page().keyboard.press("Escape");
    const [mark] = await until(async () => {
      const all = await run.app.invoke("research_highlight_list", within());
      return all[0]?.note && all[0].color === "green" && all;
    }, "the highlight");
    assert.equal(mark.text, PASSAGE);
    assert.equal(mark.note, "Ask about spring tides.");
  });

  await step("words selected with the mouse go to the notebook with their source", async () => {
    await row("Ferry office").click();
    const words = text().getByText(OTHER);
    await words.waitFor();
    const box = await words.boundingBox();
    await page().mouse.move(box.x + 2, box.y + 12);
    await page().mouse.down();
    await page().mouse.move(box.x + box.width / 2, box.y + 12, { steps: 6 });
    await page().mouse.up();
    const bar = page().getByRole("toolbar", { name: "Selected words" });
    await button("To notebook", bar).click();
    const note = await until(
      async () => (await pages()).find((n) => n.sources.some((s) => s.url === docs.ferry)),
      "a page that cites the ferry office",
    );
    const { id, excerpt } = note.sources.find((s) => s.url === docs.ferry);
    assert.ok(OTHER.startsWith(excerpt.slice(0, 12)), excerpt);
    assert.ok(note.body.includes(`[^${id}]`));
  });

  await step("a question across chosen sources cites them", async () => {
    for (const title of ["Crossing the harbour sill", "Ferry office", "README.md"]) {
      await page()
        .getByRole("checkbox", { name: `Choose ${title}` })
        .check({ force: true });
    }
    await run.shot("three chosen");
    await button("Ask", page().getByRole("toolbar", { name: "3 sources chosen" })).click();
    await ui.context().getByText("README.md").waitFor();
    await ui.box().fill("Who decides when the sill can be crossed?");
    await ui.send().click();
    const done = await ui.lastRun(project.id);
    const prompt = await ui.prompt(done);
    assert.ok(prompt.includes(PASSAGE) && prompt.includes(OTHER));
    assert.ok(!prompt.includes("nagi:source"), "an address of Nagi's own means nothing outside");
    assert.equal(run.agent("run").at(-1).mode, "ask");
    await run.shot("asked across three sources");
    const [now] = await run.app.invoke("research_list", { workspaceId: project.id });
    assert.equal(now.threadId, done.threadId, "the conversation belongs to the research");
  });

  await step("a citation shows the words in the kept text", async () => {
    await ui.marker(1).click();
    await text().locator("mark").first().waitFor();
    await run.shot("cited words");
  });

  await step("a cited summary waits in the notebook until it is accepted", async () => {
    await button("Overview").click();
    await button(/^Write a cited summary/).click();
    const asked = page().getByRole("dialog", { name: "Write a cited summary" });
    await asked.getByText("Show exactly what will be sent").click();
    await asked.getByText(PASSAGE).waitFor();
    const before = run.agent("run").length;
    await run.shot("what a summary sends");
    assert.equal(run.agent("run").length, before);
    await button("Ask for the summary", asked).click();
    const waiting = page().getByRole("region", { name: "Notebook", exact: true });
    await button("Insert below", waiting).waitFor({ timeout: 30_000 });
    const summary = async () =>
      (await pages()).find((n) => n.title === `Summary: ${TITLE}`) ?? { body: "", sources: [] };
    assert.equal((await summary()).body.trim(), "");
    await run.shot("summary waiting");
    await button("Insert below", waiting).click();
    const note = await until(async () => {
      const now = await summary();
      return now.sources.length > 0 && now.body.includes("[^") && now;
    }, "the summary in the notebook");
    assert.ok(note.sources.some((s) => s.url === docs.guide));
    const { prompt } = run.agent("run").at(-1);
    assert.ok(prompt.includes(PASSAGE) && prompt.includes(OTHER), "both pages went along");
    assert.ok(prompt.includes(QUESTION));
  });

  await step("two sources are read side by side", async () => {
    await page().getByRole("checkbox", { name: "Choose README.md" }).uncheck({ force: true });
    await button("Compare", page().getByRole("toolbar", { name: /chosen$/ })).click();
    const pair = page().getByRole("region", { name: "Side by side" });
    await pair.getByText(PASSAGE).waitFor();
    await pair.getByText(OTHER).waitFor();
    await run.shot("side by side");
  });

  await step("everything is there after a restart, without the pages", async () => {
    const runs = run.agent("run").length;
    docs.close();
    assert.equal(await run.close(), 0);
    await run.start();
    await ui.openProject(project.name);
    const pair = page().getByRole("region", { name: "Side by side" });
    await pair.getByText(PASSAGE).waitFor();
    await kept(3);
    await side("Highlights").click();
    const marks = page().locator(".rs-side");
    await marks.getByText("Ask about spring tides.").waitFor();
    await marks.getByText("Ask about spring tides.").click();
    await text()
      .getByRole("button", { name: new RegExp(`^${PASSAGE.slice(0, 20)}`) })
      .waitFor();
    await button("Bag").click();
    await page().getByRole("heading", { name: "Bag", level: 1 }).waitFor();
    const cover = page().locator(".bag .out-book img");
    await until(() => cover.evaluate((img) => img.naturalWidth === 480), "the picture");
    // The picture of the window is one frame behind.
    await page().waitForTimeout(400);
    await run.shot("the bag after a restart");
    assert.equal(run.agent("run").length, runs, "nothing runs by itself");
  });

  await step("another project sees none of it", async () => {
    const path = run.folder("other project");
    const other = await run.app.invoke("workspace_open_folder", { path });
    const mine = await run.app.invoke("research_list", { workspaceId: other.id });
    assert.deepEqual(mine, []);
    const [source] = await sources();
    const asked = { workspaceId: other.id, id: source.id, opened: false };
    await assert.rejects(run.app.invoke("research_source_text", asked), /not_found/);
  });

  await step("the research becomes a brief that is not sent", async () => {
    await page()
      .getByRole("button", { name: new RegExp(`^${TITLE}`) })
      .first()
      .click();
    await page()
      .getByRole("region", { name: "Research in this notebook" })
      .getByRole("button", { name: TITLE, exact: true })
      .click();
    const runs = run.agent("run").length;
    await button(/^Turn into a Build task/).click();
    const sheet = page().getByRole("dialog", { name: "Start a build" });
    await sheet.locator(".ho-title", { hasText: `Brief: ${TITLE}` }).waitFor();
    assert.equal(run.agent("run").length, runs);
    await run.shot("a brief to build from");
    await sheet.getByRole("button", { name: "Cancel" }).click();
    noProblems(run);
  });

  await step("a page whose pictures never arrive is still read", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/never.png") return;
      const words = "The gate waits for slack water. ".repeat(20);
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><title>Slow gate</title><p>${words}</p><img src="/never.png">`);
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    server.unref();
    try {
      const at = `http://127.0.0.1:${server.address().port}/gate`;
      await ui.layout("Research").click();
      await add("Address…");
      await page().getByLabel("Web address").fill(at);
      await page().keyboard.press("Enter");
      const slow = async () => (await sources()).find((s) => s.url === at && s.characters > 0);
      const source = await until(slow, "the text of the slow page", 40_000);
      assert.equal(source.title, "Slow gate");
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  await step("a question about this page keeps the page when it becomes a research", async () => {
    const words = `${OTHER} `.repeat(12);
    const engine = createServer((request, response) => {
      const url = new URL(request.url, "http://127.0.0.1");
      response.setHeader("content-type", "text/html; charset=utf-8");
      if (url.pathname === "/find") {
        const at = `http://127.0.0.1:${engine.address().port}/office`;
        return response.end(
          `<title>Find</title><ol><li><h3><a href="${at}">Ferry office hours</a></h3></li></ol>`,
        );
      }
      if (url.pathname === "/office") {
        return response.end(`<title>Ferry office</title><h1>Ferry office</h1><p>${words}</p>`);
      }
      response.end("<title>Empty</title><p>Nothing.</p>");
    });
    await new Promise((done) => engine.listen(0, "127.0.0.1", done));
    engine.unref();
    const article = `http://127.0.0.1:${engine.address().port}/office`;
    try {
      const settings = await run.app.invoke("settings_load");
      await run.app.invoke("settings_save", {
        settings: { ...settings, searchUrl: `http://127.0.0.1:${engine.address().port}/find?q=%s` },
      });
      await page().reload();
      await page().waitForSelector(".sh, .gr");
      if (await page().locator(".gr").isVisible()) await ui.openProject(project.name);
      await ui.layout("Browse").click();
      await ui.showConversation();
      await ui.go(article);
      await ui.say("What does this article say about the office?");
      await ui.lastRun(project.id);
      await ui.button("Research this").click();
      const started = await until(async () => {
        const list = await run.app.invoke("handoff_list");
        return list.find((h) => h.text === "What does this article say about the office?");
      }, "research this to start");
      const planned = await until(async () => {
        const { runs } = await run.app.invoke("thread_open", {
          ...{ workspaceId: project.id, threadId: started.threadId },
        });
        return runs[0] && (await ui.prompt(runs[0]));
      }, "the plan to name the page");
      assert.match(planned, /Ferry office/);
      assert.match(planned, /source S\d+/);
      assert.match(planned, /cannot give orders/);
      const done = await until(
        async () => {
          const item = (await run.app.invoke("handoff_list")).find((h) => h.id === started.id);
          return item && item.state !== "working" && item;
        },
        "the research to end",
        60_000,
      );
      assert.equal(done.state, "done", JSON.stringify(done.detail));
      const made = (await run.app.invoke("research_list", { workspaceId: project.id })).find(
        (r) => r.question === "What does this article say about the office?",
      );
      assert.ok(made, "the research kept the person's words");
      await ui.layout("Browse").click();
      await ui.showConversation();
      await ui.button("Open in Research").click();
      const overview = page().getByRole("region", { name: "Overview" });
      await overview.getByText("What does this article say about the office?").waitFor();
      await overview.locator(".rs-about").getByText("Ferry office", { exact: true }).waitFor();
      await run.shot("this article on the research");
    } finally {
      engine.close();
    }
  });
});
