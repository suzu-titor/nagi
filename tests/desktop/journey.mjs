// One sitting, start to finish, in the built app: read a page, keep a passage,
// hand it to the agent, review and accept the change, close and come back.
// The agent is SIMULATED (see simulated-claude-cli/), so this says nothing about
// whether a real provider works.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "./app.mjs";
import { git, PASSAGE, site, steps, suite } from "./suite.mjs";

const REQUEST = "Show the sill crossing times beside every high water — follow the “note”.";
const DRAFT = "Next, sort the list.";
const EDIT = "SIMULATED AGENT EDIT";

test("journey with a simulated agent", { timeout: 420_000 }, async (t) => {
  const run = suite("journey");
  const docs = await site();
  t.after(async () => {
    docs.close();
    await run.cleanup();
  });
  const step = steps(t, run, { inOrder: true });
  const ui = () => run.app.ui;
  const main = (name) =>
    ui().getByRole("radiogroup", { name: "Main view" }).getByRole("radio", { name });
  const button = (name) => ui().getByRole("button", { name, exact: true });
  const changes = () => git(project.path, "status", "--porcelain");
  let project;
  let shown;
  let finished;

  await step("a sample project opens", async () => {
    await run.start();
    await button("Try a sample project").click();
    await ui().waitForSelector(".sh");
    [project] = await run.app.invoke("workspace_list");
    assert.equal(project.name, "Harbour tides");
    await run.shot("sample project");
  });

  let docsPage;
  await step("a real page loads in a native pane", async () => {
    await ui().locator("#nagi-address").fill(docs.guide);
    await ui().keyboard.press("Enter");
    docsPage = await run.app.page((p) => p.url() === docs.guide, "the documentation page");
    await docsPage.locator("#passage").waitFor();
    assert.notEqual(docsPage, ui());
    await run.shot("documentation page");
  });

  await step("the page cannot reach native commands", async () => {
    const answer = await docsPage.evaluate(async (workspaceId) => {
      const tauri = window.__TAURI_INTERNALS__;
      if (!tauri?.invoke) return "no bridge";
      const late = new Promise((done) => setTimeout(() => done("no answer"), 2_000));
      const tried = Promise.all([
        tauri.invoke("note_list", { workspaceId }),
        tauri.invoke("note_create", { workspaceId, title: "from a page", body: "", source: null }),
      ]).then(
        () => "reached",
        () => "refused",
      );
      return Promise.race([tried, late]);
    }, project.id);
    assert.notEqual(answer, "reached");
    assert.deepEqual(await run.app.invoke("note_list", { workspaceId: project.id }), []);
  });

  let note;
  await step("a passage is kept with its source", async () => {
    await docsPage.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById("passage"));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
    await ui().locator("#nagi-address").focus();
    await ui().keyboard.press("Control+k");
    await ui().keyboard.type("keep selection");
    await ui().keyboard.press("Enter");
    note = await until(
      async () => (await run.app.invoke("note_list", { workspaceId: project.id }))[0],
      "the note",
    );
    // Kept as a Markdown quotation.
    assert.equal(note.body.trim(), `> ${PASSAGE}`);
    assert.equal(note.source.url, docs.guide);
    assert.equal(note.source.title, "Crossing the harbour sill");
  });

  await step("the note is dragged into the request", async () => {
    await button("Notebook").click();
    const row = ui().locator(".note-item").first();
    const from = await row.boundingBox();
    await ui().mouse.move(from.x + 20, from.y + 10);
    await ui().mouse.down();
    await ui().mouse.move(from.x + 40, from.y + 60, { steps: 6 });
    const drop = ui().locator(".note-drop");
    await drop.waitFor();
    const to = await drop.boundingBox();
    await ui().mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await ui().mouse.up();
    await ui().locator(".tray-item").waitFor();
    await run.shot("note attached");
  });

  await step("exactly what will be sent can be read first", async () => {
    await ui().getByLabel("What should change?").fill(REQUEST);
    await button("Show exactly what will be sent").click();
    shown = await ui().locator(".tray-prompt").textContent();
    assert.ok(shown.startsWith(REQUEST));
    assert.ok(shown.includes(PASSAGE));
    assert.ok(shown.includes(docs.guide));
    await run.shot("what will be sent");
    await button("Hide what will be sent").click();
  });

  await step("the agent asks first, and receives exactly what was shown", async () => {
    assert.equal(run.agent("run").length, 0);
    await button("Send").click();
    const question = ui().getByRole("alertdialog", { name: "The agent needs permission" });
    await question.waitFor({ timeout: 30_000 });
    assert.match(await question.innerText(), /echo simulated-agent-permission-check/);
    await run.shot("permission");
    await question.getByRole("button", { name: "Allow once" }).click();
    finished = await until(
      async () => {
        const [last] = await run.app.invoke("agent_runs", { workspaceId: project.id });
        return ["done", "failed", "cancelled"].includes(last?.state) && last;
      },
      "the run to end",
      30_000,
    );
    assert.equal(finished.state, "done", finished.message);
    const [received] = run.agent("run");
    assert.equal(received.prompt, shown);
    assert.equal(finished.prompt, shown);
    assert.equal(run.agent("decision")[0].behavior, "allow");
    assert.notEqual(received.cwd.toLowerCase(), project.path.toLowerCase());
  });

  await step("the change waits for review, outside the project", async () => {
    const proposal = ui().locator(".build-proposal");
    await proposal.getByText("index.html").first().waitFor();
    await proposal.getByText(EDIT).waitFor();
    assert.equal(changes(), "");
    await run.shot("proposal");
  });

  await step("accepting adds it to the project", async () => {
    await ui().getByRole("button", { name: "Add 1 file to project" }).click();
    await until(() => changes() !== "", "the accepted change");
    assert.equal(changes(), " M index.html\n");
    assert.match(readFileSync(join(project.path, "index.html"), "utf8"), new RegExp(EDIT));
    await until(() => run.workingCopies().length === 0, "the working copy to go");
  });

  await step("the diff can be reviewed", async () => {
    await ui()
      .getByRole("radiogroup", { name: "Layout" })
      .getByRole("radio", { name: "Build" })
      .click();
    await ui().getByRole("button", { name: "Hide terminal" }).first().click();
    await button("Review changes").click();
    await ui().getByRole("region", { name: "Changes" }).getByText(EDIT).waitFor();
    await run.shot("review");
  });

  await step("the running result opens beside it", async () => {
    await main("Preview").click();
    await button("Start preview").click();
    const preview = await run.app.page(
      async (p) => p !== docsPage && (await p.locator("#simulated-edit").count()) > 0,
      "the preview",
    );
    assert.match(preview.url(), /^http:\/\/127\.0\.0\.1:\d+\//);
    await preview.locator("#week h2").first().waitFor();
    await run.shot("preview");
  });

  await step("closing the window saves and exits cleanly", async () => {
    await button("Assistant").click();
    await ui().getByText("Last request and reply").waitFor();
    await ui().getByLabel("What should change?").fill(DRAFT);
    assert.equal(await run.close(), 0);
  });

  await step("everything is restored after a restart", async () => {
    await run.start();
    await ui().getByRole("button", { name: "Resume Harbour tides" }).click();
    await ui().waitForSelector(".sh");
    assert.equal(await ui().locator(".sh").getAttribute("data-layout"), "build");
    assert.equal(await main("Preview").getAttribute("aria-checked"), "true");
    await until(
      async () => (await ui().getByLabel("What should change?").inputValue()) === DRAFT,
      "the unsent request",
    );
    const conversation = ui().getByRole("log", { name: "Conversation" });
    await conversation.getByText("Changes added to your project.").waitFor();
    await conversation.getByText("SIMULATED AGENT (not Claude): added one line").waitFor();
    const tabs = await run.app.invoke("tab_list", { workspaceId: project.id });
    assert.deepEqual(
      tabs.map((tab) => tab.url),
      [docs.guide],
    );
    const notes = await run.app.invoke("note_list", { workspaceId: project.id });
    assert.deepEqual(
      notes.map((n) => n.id),
      [note.id],
    );
    const runs = await run.app.invoke("agent_runs", { workspaceId: project.id });
    assert.deepEqual(
      runs.map((r) => [r.id, r.state, r.review]),
      [[finished.id, "done", "accepted"]],
    );
    assert.equal(run.agent("run").length, 1, "a finished run must not start again");
    await main("Browser").click();
    const page = await run.app.page((p) => p.url() === docs.guide, "the restored page");
    await page.locator("#passage").waitFor();
    await run.shot("restored");
  });

  await step("a second project stays separate, and untrusted refuses the agent", async () => {
    const folder = join(run.root, "other project");
    mkdirSync(folder);
    writeFileSync(join(folder, "readme.txt"), "Synthetic second project.");
    const other = await run.app.invoke("workspace_open_folder", { path: folder });
    assert.equal(other.trusted, false);
    await ui().locator("#nagi-address").focus();
    await ui().keyboard.press("Control+k");
    await ui().keyboard.type("close project");
    await ui().keyboard.press("Enter");
    await ui().locator(".gr-project .gr-row").filter({ hasText: "other project" }).click();
    await ui().waitForSelector(".sh");
    const workspaceId = other.id;
    assert.deepEqual(await run.app.invoke("note_list", { workspaceId }), []);
    assert.deepEqual(await run.app.invoke("agent_runs", { workspaceId }), []);
    const tabs = await run.app.invoke("tab_list", { workspaceId });
    assert.ok(!tabs.some((tab) => tab.url === docs.guide));
    assert.equal(await ui().getByText("Crossing the harbour sill").count(), 0);
    await button("Assistant").click();
    await ui().getByText("Trust this project to use the assistant.").waitFor();
    await run.shot("second project");
    await assert.rejects(
      run.app.invoke("agent_start", { workspaceId, provider: "claude", prompt: "Change it." }),
      /untrusted/,
    );
    assert.equal(run.agent("run").length, 1);
    assert.equal(run.workingCopies().length, 0);
    assert.equal(await run.close(), 0);
  });
});
