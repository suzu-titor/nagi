// The Bag home of Research: a question that starts a research with tabs, a file and a
// notebook, the pictures of the notebooks, list view, pinning, search, every source of
// the project, and an unsent question kept over a restart.
// The assistant is SIMULATED. Its answers say nothing about a real provider.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { OTHER, PASSAGE } from "./suite.mjs";
import { noProblems } from "./ui.mjs";

const TIDES = "The sill dries two hours before low water.";
const WALK = "Leave by the north steps.";

part("home", async ({ run, docs, ui, step }) => {
  let project;
  const page = () => ui.page();
  const button = (name, within) => (within ?? page()).getByRole("button", { name }).first();
  const question = () => page().getByRole("region", { name: "Ask a question" });
  const field = () => page().getByRole("textbox", { name: "Your question" });
  const bag = () => page().getByRole("region", { name: "Notebooks in this bag" });
  const viewTab = (name) =>
    page()
      .getByRole("radiogroup", { name: "Show the bag as" })
      .getByRole("radio", { name, exact: true });
  const chips = () =>
    page().getByRole("list", { name: "Goes with this question" }).getByRole("listitem");
  const goesAlong = (count) =>
    until(
      async () =>
        (await chips().count()) === count &&
        (await question().locator(".rs-reading").count()) === 0,
      `${count} things beside the question`,
      30_000,
    );
  const add = async (from) => {
    await button("Add to your question").click();
    await ui.menu(from).click();
  };
  const all = () => run.app.invoke("research_list", { workspaceId: project.id });
  const newest = async (title) => {
    await page().getByRole("heading", { name: title, level: 1 }).waitFor();
    // The assistant may have found a better title already. The one begun last is meant.
    const made = (await all()).sort((a, b) => b.createdAt - a.createdAt)[0];
    const sources = await run.app.invoke("research_source_list", {
      ...{ workspaceId: project.id, researchId: made.id },
    });
    return { made, sources };
  };
  /** The run that this research's conversation began with. */
  const asked = (threadId) =>
    until(
      async () => {
        const thread = await run.app.invoke("thread_open", { workspaceId: project.id, threadId });
        return thread.runs[0]?.state === "done" && thread.runs[0];
      },
      "an answer",
      30_000,
    );

  /** Opens the QuestionBox inside the Bag. */
  const openAsk = async () => {
    await page().locator(".bag").getByRole("button", { name: "Ask", exact: true }).click();
  };
  /** From a research to the empty field for the next question. */
  const toAsk = async () => {
    await button("Bag").click();
    await openAsk();
  };
  await step("a plain question becomes a research with an answer on its way", async () => {
    await run.start();
    project = await ui.openSample();
    await ui.go(docs.guide);
    await ui.newTab(docs.ferry);
    await ui.layout("Research").click();
    await page().getByRole("heading", { name: "What do you want to find out?" }).waitFor();
    await run.shot("the first home");
    // Looking things up has a suite of its own, with a search engine on this computer.
    await button("Search the web").click();
    await field().fill("Who may cross the sill at night?");
    await field().press("Enter");
    const { made, sources } = await newest("Boats and the sill");
    assert.equal(made.question, "Who may cross the sill at night?");
    const books = await run.app.invoke("notebook_list", { workspaceId: project.id });
    const book = books.find((b) => b.id === made.notebookId);
    assert.deepEqual([book.title, book.color, book.symbol], [made.title, "green", "compass"]);
    assert.deepEqual(sources, []);
    assert.ok(made.notebookId, "it has a notebook of its own");
    const done = await asked(made.threadId);
    assert.equal(done.text, "Who may cross the sill at night?");
    assert.equal(run.agent("run").at(-1).mode, "ask");
    await run.shot("answered in the workspace");
    await toAsk();
    assert.equal(await field().inputValue(), "", "asked is asked");
  });

  await step("open tabs go along, and what is shown is what is sent", async () => {
    await add("Open tabs…");
    const dialog = page().getByRole("dialog");
    await dialog.getByRole("checkbox", { name: /^Crossing the harbour sill/ }).check();
    await dialog.getByRole("checkbox", { name: /^Ferry office/ }).check();
    await button(/^Add 2 pages/, dialog).click();
    await goesAlong(2);
    await button("Start with").click();
    await ui.menu("Compare").click();
    await button("Show exactly what will be sent").click();
    await question().getByText(PASSAGE).first().waitFor();
    const shown = await question().locator(".cv-box").textContent();
    await run.shot("what will be sent");
    await button("Ask", question()).click();
    const { made, sources } = await newest("Comparing Crossing the harbour sill and 1 more");
    assert.deepEqual(
      sources.map((s) => s.url),
      [docs.guide, docs.ferry],
    );
    const prompt = await ui.prompt(await asked(made.threadId));
    assert.ok(prompt.includes(PASSAGE) && prompt.includes(OTHER));
    const own = shown.slice(shown.indexOf("-----BEGIN"), shown.lastIndexOf("-----END"));
    assert.ok(own.length > 200 && prompt.includes(own), "the same words, to the letter");
    await toAsk();
  });

  await step("a file and a whole notebook go along", async () => {
    const make = async (title, pages) => {
      const book = await run.app.invoke("notebook_create", {
        ...{ workspaceId: project.id, title, color: "green", symbol: "compass", texture: "cloth" },
      });
      for (const [name, body] of pages) {
        await run.app.invoke("note_create", {
          ...{ workspaceId: project.id, notebookId: book.id, title: name, body, sources: [] },
        });
      }
      return book;
    };
    await make("Harbour walks", [
      ["Tides", TIDES],
      ["The way", `## Out\n\n${WALK}\n\n> ${TIDES}\n\n- Boots\n- Rope`],
    ]);
    // The notebook was made behind the window's back, so the project is opened anew.
    await ui.command("close project");
    await page().locator(".gr").waitFor();
    await ui.openProject(project.name);
    await bag().waitFor();
    await openAsk();
    await field().waitFor();
    await add("File from this project…");
    await button("README.md", page().getByRole("dialog")).click();
    await goesAlong(1);
    await add("Notebook…");
    await button(/^Harbour walks/, page().getByRole("dialog")).click();
    await goesAlong(2);
    await field().fill("When should we leave? We have two hours.");
    await field().press("Enter");
    const { made, sources } = await newest("When should we leave?");
    assert.deepEqual(sources.map((s) => s.kind).sort(), ["file", "note", "note"]);
    const prompt = await ui.prompt(await asked(made.threadId));
    assert.ok(prompt.includes(TIDES) && prompt.includes(WALK));
    assert.ok(!prompt.includes("nagi:source"), "an address of Nagi's own means nothing outside");
    await button("Bag").click();
  });

  await step("a notebook shows its page, opens at it and goes back", async () => {
    const book = bag().getByRole("button", { name: /^Harbour walks/ });
    await book.waitFor();
    const ink = book.locator(".out-ink");
    await until(async () => (await ink.locator("b").textContent()) === "The way", "its last page");
    assert.equal(await ink.locator('[data-kind="heading"]').textContent(), "Out");
    assert.equal(await ink.locator('[data-kind="quote"]').textContent(), TIDES);
    assert.equal(await ink.locator('[data-kind="list"]').count(), 2);
    await run.shot("notebooks with their pages");
    await book.click();
    await until(async () => (await ui.noteTitle().inputValue()) === "The way", "that page");
    await run.shot("opened from its picture");
    // What is written in it is on the picture right after.
    await ui.noteTitle().fill("The way out");
    await button("Hide notebook").click();
    await bag().waitFor();
    await until(async () => (await ink.locator("b").textContent()) === "The way out", "the change");
    const moving = page().locator("[data-leaving], [data-growing]");
    await until(async () => (await moving.count()) === 0, "the movement to end", 2_000);
  });

  await step(
    "list view, pinning, search and every source of the project work in the bag",
    async () => {
      await viewTab("List").click();
      await bag()
        .getByRole("button", { name: /^Harbour walks/ })
        .waitFor();
      await run.shot("the bag as a list");
      await viewTab("Notebooks").click();

      await bag()
        .getByRole("button", { name: /^Harbour walks/ })
        .click({ button: "right" });
      await page()
        .getByRole("menuitem", { name: /^Pin to front/ })
        .click();
      const pinned = page().getByRole("region", { name: "Pinned notebooks" });
      await pinned.getByRole("button", { name: /^Harbour walks/ }).waitFor();

      const search = page().getByRole("textbox", { name: "Search notebooks, pages and sources" });
      await search.fill("north steps");
      await page()
        .getByRole("button", { name: /The way out/ })
        .waitFor();
      await search.press("Escape");

      await viewTab("Sources").click();
      const allSources = page().getByRole("region", { name: "Sources in this bag" });
      await allSources.getByRole("button", { name: /^README\.md/ }).waitFor();
      await allSources.getByRole("button", { name: /^Crossing the harbour sill/ }).waitFor();
      await allSources.getByRole("button", { name: /^Ferry office/ }).waitFor();
      await run.shot("every source");
      await viewTab("Notebooks").click();
    },
  );

  await step("an unsent question is there after a restart, with what goes along", async () => {
    await openAsk();
    await field().waitFor();
    await add("Open tabs…");
    const dialog = page().getByRole("dialog");
    await dialog.getByRole("checkbox", { name: /^Ferry office/ }).check();
    await button(/^Add 1 page/, dialog).click();
    await goesAlong(1);
    await field().fill("What is still open");
    const runs = run.agent("run").length;
    assert.equal(await run.close(), 0);
    await run.start();
    await ui.openProject(project.name);
    await until(async () => (await field().inputValue()) === "What is still open", "the words");
    await goesAlong(1);
    // This page is not loaded now, and is read all the same, with the home on screen.
    await add("Open tabs…");
    await page()
      .getByRole("dialog")
      .getByRole("checkbox", { name: /^Crossing the harbour sill/ })
      .check();
    await button(/^Add 1 page/, page().getByRole("dialog")).click();
    await goesAlong(2);
    assert.ok(await field().isVisible());
    await button("Show exactly what will be sent").click();
    await question().getByText(PASSAGE).first().waitFor();
    await run.shot("kept over a restart");
    assert.equal(run.agent("run").length, runs, "nothing runs by itself");
    const pinnedBook = (await run.app.invoke("notebook_list", { workspaceId: project.id })).find(
      (b) => b.pinned && b.favorite,
    );
    assert.equal(pinnedBook.title, "Harbour walks");
    noProblems(run);
  });
});
