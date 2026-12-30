// The rest of the first-time tester's day, after the herb walk: modes keep their own
// tabs and conversation, projects fold and take a tab, the Bag holds notebooks and
// pages, an older Build conversation is in the new Build, an agent asks while the
// person is elsewhere, and a restart keeps all of it. Assistants are SIMULATED.
//
// Presses and waits are counted as in herbs.mjs. "whole.json" sits beside the pictures.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { until } from "./app.mjs";
import { build, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

needsBuild();

part(
  "whole",
  async ({ run, docs, ui, step }) => {
    const b = build(run);
    const page = () => ui.page();
    const did = [];
    let now = "";
    const press = async (what, where, seen) => {
      const from = Date.now();
      await where.click();
      await seen?.();
      did.push({ part: now, kind: "press", what, ms: Date.now() - from });
    };
    const write = async (what, where, text) => {
      await where.fill(text);
      did.push({ part: now, kind: "write", what, ms: 0 });
    };
    const doing = (name, work) =>
      step(name, async () => {
        now = name;
        await work();
        await run.shot(name);
      });
    const shows = (locator, ms = 60_000) => locator.first().waitFor({ timeout: ms });
    const named = (name, within = page()) =>
      within.getByRole("button", { name, exact: true }).first();
    const mark = (name) => page().locator(`[data-mode-name="${name}"]`);
    const openMode = (name) => page().locator(`[data-mode-name="${name}"][aria-current]`);
    const head = (name) => page().locator(`[data-place-name="${name}"]`);
    const holder = (name) =>
      page()
        .locator(".pj")
        .filter({ has: head(name) });
    const rows = (name) => holder(name).locator("[data-tab], [data-line]");
    const tiles = () => page().getByRole("list", { name: "Modes" });
    const tabsOf = async (project) =>
      (await run.app.invoke("tab_list", { workspaceId: project.id })).map((t) => t.url);

    let studyTab;
    let workTab;
    let garden;
    let lantern;
    let olderId;
    let buildId;

    await doing("1 each mode keeps its tabs and conversation", async () => {
      await b.start();
      await shows(tiles());
      await press("Study", named("Study", tiles()), () => shows(openMode("Study")));
      studyTab = docs.guide;
      await ui.go(studyTab);
      did.push({ part: now, kind: "write", what: "the address", ms: 0 });
      await ui.showConversation();
      await ui.newConversation();
      await write("a question", ui.box(), "What is the harbour guide about?");
      await press("Send", ui.send(), () =>
        shows(ui.messages().getByText("What is the harbour guide about?")),
      );
      await press("Work", mark("Work"), () => shows(openMode("Work")));
      workTab = docs.ferry;
      await ui.go(workTab);
      did.push({ part: now, kind: "write", what: "the address", ms: 0 });
      await ui.showConversation();
      await ui.newConversation();
      await write("a question", ui.box(), "When does the ferry leave?");
      await press("Send", ui.send(), () =>
        shows(ui.messages().getByText("When does the ferry leave?")),
      );
      await press("Study", mark("Study"), () => shows(openMode("Study")));
      await run.app.page((p) => p.url() === studyTab, "the Study tab");
      await ui.showConversation();
      await shows(ui.messages().getByText("What is the harbour guide about?"));
      assert.equal(await page().getByText("When does the ferry leave?").count(), 0);
      await press("Work", mark("Work"), () => shows(openMode("Work")));
      await run.app.page((p) => p.url() === workTab, "the Work tab");
      await ui.showConversation();
      await shows(ui.messages().getByText("When does the ferry leave?"));
    });

    await doing("2 projects fold, take a tab, and come back", async () => {
      garden = await run.app.invoke("workspace_open_folder", { path: run.folder("Garden") });
      lantern = await run.app.invoke("workspace_open_folder", { path: run.folder("Lantern") });
      await run.app.invoke("space_put", { id: "work", projectId: garden.id });
      await run.app.invoke("space_put", { id: "work", projectId: lantern.id });
      await run.app.invoke("tab_create", { workspaceId: garden.id, url: docs.growing });
      await run.app.invoke("tab_create", { workspaceId: lantern.id, url: docs.replaced });
      await page().reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
      await page().waitForLoadState("domcontentloaded");
      await shows(tiles().or(head("Garden")));
      if (await tiles().isVisible()) {
        await press("Work", named("Work", tiles()), () => shows(openMode("Work")));
      }
      await shows(head("Garden"));
      await shows(head("Lantern"));
      // Fold buttons sit on a project that is not the open one, and show on hover.
      await ui.button("Show the tabs of Garden").click({ force: true });
      did.push({ part: now, kind: "press", what: "show Garden", ms: 0 });
      await shows(rows("Garden"));
      await ui.button("Hide the tabs of Garden").click({ force: true });
      did.push({ part: now, kind: "press", what: "fold Garden", ms: 0 });
      await until(async () => (await rows("Garden").count()) === 0, "folded");
      await press("Garden", head("Garden"), () =>
        shows(page().locator("[data-place-name=Garden][aria-current]")),
      );
      const moving = docs.growing;
      const tab = rows("Garden").first();
      await tab.click({ button: "right" });
      did.push({ part: now, kind: "press", what: "the tab menu", ms: 0 });
      await press("Move to project", ui.menu("Move to project"), () => shows(ui.menu("Lantern")));
      await press("Lantern", ui.menu("Lantern"), () =>
        until(async () => (await tabsOf(lantern)).includes(moving), "the tab in Lantern"),
      );
      assert.ok(!(await tabsOf(garden)).includes(moving));
      await head("Lantern").click({ button: "right" });
      did.push({ part: now, kind: "press", what: "the project menu", ms: 0 });
      await press("Archive project", ui.menu("Archive project"), () =>
        until(async () => (await head("Lantern").count()) === 0, "Lantern put away"),
      );
      await mark("Work").click();
      did.push({ part: now, kind: "press", what: "Work", ms: 0 });
      await press("Archived projects", ui.menu("Archived projects"), () =>
        shows(ui.menu("Lantern")),
      );
      await press("Lantern", ui.menu("Lantern"), () => shows(head("Lantern")));
      assert.ok((await tabsOf(lantern)).includes(moving));
    });

    await doing("3 the Bag, a page, and a page moved", async () => {
      await press("Garden", head("Garden"), () => shows(page().locator(".sh")));
      await press("Research", ui.layout("Research"), () =>
        shows(page().getByRole("heading", { name: /Bag|Start your first notebook|notebook/i })),
      );
      if (await page().getByRole("heading", { name: "Start your first notebook" }).count()) {
        await press("New notebook", named("New notebook"), () =>
          shows(page().getByRole("dialog", { name: "New notebook" })),
        );
      } else {
        await press("New notebook", named("New notebook"), () =>
          shows(page().getByRole("dialog", { name: "New notebook" })),
        );
      }
      const first = page().getByRole("dialog", { name: "New notebook" });
      await write("the title", first.getByLabel("Title"), "Field log");
      await press("Create notebook", named("Create notebook", first), () =>
        shows(page().getByRole("heading", { name: /no pages yet|Field log/ })),
      );
      await press("New page", named("New page"), () => shows(ui.noteTitle()));
      await write("the page title", ui.noteTitle(), "Sill");
      await write("the page", ui.noteBody(), "Check the inner wall.");
      await page().waitForTimeout(400);
      await press("Bag", page().locator(".rs-side").getByRole("button", { name: "Bag" }), () =>
        shows(page().getByRole("heading", { name: "Bag", level: 1 })),
      );
      await press("New notebook", named("New notebook"), () =>
        shows(page().getByRole("dialog", { name: "New notebook" })),
      );
      const second = page().getByRole("dialog", { name: "New notebook" });
      await write("the title", second.getByLabel("Title"), "Lights");
      await press("Create notebook", named("Create notebook", second), () =>
        shows(page().getByRole("heading", { name: /no pages yet|Bag|Lights/ })),
      );
      await press("Bag", page().locator(".rs-side").getByRole("button", { name: "Bag" }), () =>
        shows(page().getByRole("heading", { name: "Bag", level: 1 })),
      );
      await press("Field log", page().getByRole("button", { name: /^Field log/ }), () =>
        shows(ui.noteTitle().or(page().getByRole("heading", { name: /no pages yet|Field log/ }))),
      );
      if (!(await ui.noteTitle().isVisible())) {
        await press("Sill", page().getByRole("button", { name: "Sill" }), () =>
          shows(ui.noteTitle()),
        );
      }
      await press("More for this page", ui.button("More for this page"), () =>
        shows(page().getByRole("menuitem", { name: "Lights" })),
      );
      await press("Lights", page().getByRole("menuitem", { name: "Lights" }), () =>
        until(async () => {
          const books = await run.app.invoke("notebook_list", { workspaceId: garden.id });
          const lights = books.find((one) => one.title === "Lights");
          const notes = await run.app.invoke("note_list", {
            workspaceId: garden.id,
            notebookId: lights.id,
          });
          return notes.some((n) => n.title.startsWith("Sill") || n.body.includes("inner wall"));
        }, "the page in Lights"),
      );
    });

    await doing("4 an earlier Build conversation is in the new one", async () => {
      await press("Browse", ui.layout("Browse"), () => shows(page().locator(".sh")));
      await run.app.invoke("workspace_set_trusted", { id: garden.id, trusted: true });
      const db = new DatabaseSync(join(run.data, "nagi.db"));
      const at = Date.now() - 86_400_000;
      db.prepare(
        `INSERT INTO threads(id, workspace_id, title, origin, settled_at, created_at, updated_at)
       VALUES (?, ?, ?, 'build', NULL, ?, ?)`,
      ).run("older-whole", garden.id, "Tide table", at, at);
      db.prepare(
        `INSERT INTO agent_runs(id, thread_id, workspace_id, mode, provider, text, prompt, state,
         transcript, queued_at, ended_at) VALUES (?, ?, ?, 'build', 'claude', ?, ?, 'done', ?, ?, ?)`,
      ).run(
        "run-older-whole",
        "older-whole",
        garden.id,
        "Please make Tide table.",
        "not shown",
        JSON.stringify([{ kind: "text", text: "The answer about Tide table." }]),
        at,
        at,
      );
      db.close();
      await press("Build", ui.layout("Build"), () =>
        shows(
          page().getByText(/Getting Build ready|Garden isn't trusted|Tide table|New conversation/),
        ),
      );
      if (await page().getByRole("button", { name: "Trust this project…" }).count()) {
        await press("Trust this project", named("Trust this project…"), () =>
          shows(page().getByRole("button", { name: /Trust project|Trust this project/ })),
        );
        const trust = page().getByRole("button", { name: "Trust project" });
        if (await trust.count()) await press("Trust project", trust);
      }
      await until(
        async () => (await run.app.invoke("t3_status")).state === "ready",
        "Build to be ready",
        120_000,
      );
      const built = await b.shown();
      await until(
        async () => (await built.getByText("Tide table").count()) > 0,
        "the older conversation on screen",
        90_000,
      );
      const found = async () => (await b.threads()).filter((one) => one.title === "Tide table");
      await until(async () => (await found()).length === 1, "the older conversation", 30_000);
      olderId = (await found())[0].id;
      await press("Tide table", built.getByText("Tide table").first(), () =>
        shows(built.getByText("The answer about Tide table.")),
      );
    });

    await doing("5 work goes on, asks, and is answered from the corner", async () => {
      const built = await b.page();
      await press("Browse", built.getByRole("radio", { name: "Browse" }), () =>
        shows(page().locator(".sh")),
      );
      await ui.showConversation();
      await ui.newConversation();
      await write("a wish", ui.box(), "build me a herb list, ask to run something, write herbs.md");
      await press("See what goes along", named("See what goes along"), () =>
        shows(page().getByRole("dialog", { name: "Start a build" })),
      );
      const sheet = page().getByRole("dialog", { name: "Start a build" });
      await sheet.getByLabel("Build in").selectOption({ label: "Garden" });
      await press("Start building", named("Start building", sheet), () =>
        shows(page().getByRole("region", { name: /^Build: / })),
      );
      // The person walks off while the build is still being started.
      await press("Study", mark("Study"), () => shows(openMode("Study")));
      const item = await until(
        async () => (await run.app.invoke("handoff_list")).find((h) => h.detail.serviceId),
        "the conversation in Build",
        90_000,
      );
      buildId = item.detail.serviceId;
      await b.thread(buildId, (one) => one.state === "permission", 90_000);
      const card = page().getByRole("dialog", { name: "A build needs you" });
      const pill = page().getByRole("button", { name: /^In the background: / });
      await until(
        async () => (await card.count()) > 0 || (await pill.count()) > 0,
        "the corner to say it needs you",
        30_000,
      );
      // The earlier Build puts the card up by itself. A person can also open the pill.
      if ((await card.count()) === 0) {
        await press("1 needs you", pill, () =>
          shows(page().getByRole("dialog", { name: /A build needs you|In the background/ })),
        );
      }
      await page().waitForTimeout(700);
      const allow = ui.yes();
      await shows(allow, 10_000);
      await press("Allow once", allow, () =>
        b.thread(buildId, (one) => one.state === "done", 90_000),
      );
      assert.equal(await openMode("Study").count(), 1);
    });

    await doing("6 after a restart all of it is still there", async () => {
      await run.close();
      await b.start();
      await page().waitForLoadState();
      await shows(tiles());
      await press("Study", named("Study", tiles()), () => shows(openMode("Study")));
      await run.app.page((p) => p.url() === studyTab, "the Study tab");
      await ui.showConversation();
      await shows(ui.messages().getByText("What is the harbour guide about?"));
      await press("Work", mark("Work"), () => shows(openMode("Work")));
      await shows(head("Garden"));
      await shows(head("Lantern"));
      assert.ok((await tabsOf(lantern)).includes(docs.growing));
      await press("Garden", head("Garden"), () => shows(page().locator(".sh")));
      await press("Research", ui.layout("Research"), () =>
        shows(page().getByRole("heading", { name: "Bag", level: 1 }).or(ui.noteTitle())),
      );
      const books = await run.app.invoke("notebook_list", { workspaceId: garden.id });
      const lights = books.find((one) => one.title === "Lights");
      const notes = await run.app.invoke("note_list", {
        workspaceId: garden.id,
        notebookId: lights.id,
      });
      assert.ok(notes.some((n) => n.title === "Sill" || n.body.includes("inner wall")));
      await press("Build", ui.layout("Build"), () =>
        shows(page().getByText(/Getting Build ready|Tide table|New conversation|Garden/)),
      );
      await until(
        async () => (await run.app.invoke("t3_status")).state === "ready",
        "Build to be ready",
        120_000,
      );
      const threads = await b.threads();
      assert.ok(threads.some((one) => one.title === "Tide table"));
      assert.ok(olderId && threads.some((one) => one.id === olderId));
      assert.ok(buildId, "the build that asked");
      assert.ok(threads.some((one) => one.id === buildId && one.state === "done"));
      noProblems(run);
    });

    const presses = did.filter((one) => one.kind === "press");
    const longest = presses.reduce((most, one) => (one.ms > most.ms ? one : most), {
      what: "",
      part: "",
      ms: 0,
    });
    console.log(`${presses.length} presses, ${did.length - presses.length} things written`);
    console.log(`the longest wait: ${longest.what} (${longest.part}), ${longest.ms} ms`);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(run.output, "whole.json"), JSON.stringify(did, null, 2));
  },
  { inOrder: false },
);
