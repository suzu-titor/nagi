// What goes wrong: no network, no agent, refused addresses, a refused or failed
// or cancelled run, a killed app and a damaged database. Every agent here is
// SIMULATED (see simulated-claude-cli/).
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { sleep, until } from "./app.mjs";
import { alive, git, site, steps, suite } from "./suite.mjs";

const EDIT = /SIMULATED AGENT EDIT/;

test("failure paths", { timeout: 420_000 }, async (t) => {
  const run = suite("failures");
  const docs = await site();
  t.after(async () => {
    docs.close();
    await run.cleanup();
  });
  const step = steps(t, run);
  let mode = "";
  const scenario = async (name, work) => {
    let passed = false;
    await step(name, async () => {
      await work();
      passed = true;
    });
    // The next scenario starts from a fresh app rather than a confused one.
    if (!passed && run.app) await run.kill().catch(() => {});
  };

  const ui = () => run.app.ui;
  const button = (name) => ui().getByRole("button", { name, exact: true });
  const request = () => ui().getByLabel("What should change?");
  /** The app, with the sample project open. Restarted only when needed. */
  const inProject = async ({ agent = true } = {}) => {
    const wanted = String(agent);
    if (!run.app || mode !== wanted) {
      await run.start({ agent });
      mode = wanted;
    }
    if (await ui().locator(".gr").isVisible()) {
      const [project] = await run.app.invoke("workspace_list");
      await button(project ? `Resume ${project.name}` : "Try a sample project").click();
      await ui().waitForSelector(".sh");
    }
    return (await run.app.invoke("workspace_list"))[0];
  };
  const panel = async (name, content) => {
    if (!(await content.isVisible())) await button(name).click();
    await content.waitFor();
  };
  const assistant = () => panel("Assistant", request());
  const runs = (project) => run.app.invoke("agent_runs", { workspaceId: project.id });
  const lastRun = (project, state) =>
    until(
      async () => {
        const last = (await runs(project)).at(-1);
        return last?.state === state && last;
      },
      `a ${state} run`,
      30_000,
    );
  const send = async (text) => {
    await assistant();
    await request().fill(text);
    await button("Send").click();
  };
  const clean = (project) => assert.equal(git(project.path, "status", "--porcelain"), "");
  const worktrees = (project) => git(project.path, "worktree", "list").trim().split("\n").length;
  const discard = async (project) => {
    await button("Discard changes").last().click();
    await until(() => run.workingCopies().length === 0, "the working copy to go");
    await until(() => worktrees(project) === 1, "Git to forget the working copy");
  };
  /** Starts a run that stays busy, and returns the processes it started. */
  const busyRun = async () => {
    const before = run.agent("waiting").length;
    await send("[simulate: wait] Tidy the harbour page.");
    await until(() => run.agent("waiting").length > before, "the simulated agent", 30_000);
    const started = run.agent("run").at(-1);
    const pids = [started.pid, started.parent, run.agent("bridge").at(-1).pid];
    assert.ok(pids.every(alive), "the agent, its launcher and the approval bridge are running");
    return pids;
  };

  await scenario("starts offline and opens a project", async () => {
    const project = await inProject({ agent: false });
    assert.equal(project.name, "Harbour tides");
  });

  await scenario("an unreachable site says so, and the tab recovers", async () => {
    await inProject({ agent: false });
    // A real, reserved site: it fails only because these tests are offline.
    await ui().locator("#nagi-address").fill("https://example.com/");
    await ui().keyboard.press("Enter");
    const alert = ui().locator(".browser-pane [role=alert]");
    await alert.waitFor({ timeout: 30_000 });
    assert.ok((await alert.innerText()).length > 10);
    await run.shot("unreachable");
    await ui().locator("#nagi-address").fill(docs.guide);
    await ui().keyboard.press("Enter");
    await run.app.page((p) => p.url() === docs.guide, "the local page");
    await alert.waitFor({ state: "detached" });
  });

  await scenario("a page keeps its place when its tab or Nagi closes", async () => {
    await inProject({ agent: false });
    const guide = () => run.app.page((p) => p.url() === docs.guide, "the page");
    const place = (y) =>
      until(async () => (await (await guide()).evaluate(() => scrollY)) === y, `the page at ${y}`);
    await ui().locator("#nagi-address").fill(docs.guide);
    await ui().keyboard.press("Enter");
    await until(async () => {
      await (await guide()).evaluate(() => scrollTo(0, 900));
      return (await guide()).evaluate(() => document.readyState === "complete" && scrollY === 900);
    }, "the page to load");
    await ui().locator("#nagi-address").focus();
    await ui().keyboard.press("Control+w");
    await until(async () => (await run.app.pages()).every((p) => p.url() !== docs.guide), "closed");
    await ui().keyboard.press("Control+Shift+t");
    await place(900);
    await (await guide()).evaluate(() => scrollTo(0, 1500));
    assert.equal(await run.close(), 0);
    await inProject({ agent: false });
    await place(1500);
  });

  await scenario("a file address is refused", async () => {
    await inProject({ agent: false });
    const file = join(run.root, "private.txt");
    writeFileSync(file, "Synthetic private text.");
    await ui().locator("#nagi-address").fill(pathToFileURL(file).href);
    await ui().keyboard.press("Enter");
    await ui().locator(".ui-toast").filter({ hasText: "http or https" }).waitFor();
    await sleep(500);
    const urls = (await run.app.pages()).map((p) => p.url());
    assert.ok(!urls.some((url) => url.startsWith("file:")), urls.join(", "));
  });

  await scenario("with no agent installed, Send is off and typing still works", async () => {
    await inProject({ agent: false });
    await assistant();
    const notice = ui().getByText("No agent is ready.");
    await notice.waitFor();
    assert.match(await notice.innerText(), /Claude Code is not installed.*Codex is not installed/);
    await request().fill("Keep this text");
    assert.ok(await button("Send").isDisabled());
    await run.shot("no agent");
  });

  await scenario("typed text survives the app being killed", async () => {
    const project = await inProject({ agent: false });
    const workspaceId = project.id;
    const note = { workspaceId, title: "Before", body: "one", source: null };
    const { id } = await run.app.invoke("note_create", note);
    await panel("Notebook", ui().locator(".note-item").first());
    await ui().locator(".note-item").first().click();
    await ui().locator(".note-title").fill("Typed just before the crash");
    await until(async () => {
      const [saved] = await run.app.invoke("note_list", { workspaceId });
      return saved.title === "Typed just before the crash";
    }, "the note to save itself");
    await assistant();
    await request().fill("Unsent when it crashed");
    await until(async () => {
      const saved = await run.app.invoke("session_load", { workspaceId });
      return saved?.composer.text === "Unsent when it crashed";
    }, "the request to save itself");
    await run.kill();

    await inProject();
    const [back] = await run.app.invoke("note_list", { workspaceId });
    assert.deepEqual([back.id, back.title], [id, "Typed just before the crash"]);
    await assistant();
    await until(
      async () => (await request().inputValue()) === "Unsent when it crashed",
      "the unsent request",
    );
  });

  await scenario("a refused permission changes nothing", async () => {
    const project = await inProject();
    await send("Add a line to the harbour page.");
    await button("Don't allow").click({ timeout: 30_000 });
    const done = await lastRun(project, "done");
    assert.equal(done.review, "none");
    assert.equal(run.agent("decision").at(-1).behavior, "deny");
    await ui().locator(".build-state", { hasText: "No files were changed." }).waitFor();
    clean(project);
    assert.equal(run.workingCopies().length, 0);
  });

  await scenario("a signed-out agent says why it stopped", async () => {
    const project = await inProject();
    await send("[simulate: signed out] Add a line.");
    const failed = await lastRun(project, "failed");
    assert.match(failed.message, /Please log in/);
    await ui()
      .locator(".build-state")
      .filter({ hasText: /Stopped with a problem.*Please log in/ })
      .waitFor();
    clean(project);
  });

  await scenario("a run can be stopped, and leaves the project alone", async () => {
    const project = await inProject();
    const pids = await busyRun();
    await button("Stop").click();
    const cancelled = await lastRun(project, "cancelled");
    await until(() => !pids.some(alive), "the agent's processes to end");
    await button("Send").waitFor();
    clean(project);
    assert.equal(cancelled.review, "open");
    await run.shot("cancelled");
    await discard(project);
    clean(project);
  });

  await scenario("an agent does not outlive a killed app", async () => {
    const project = await inProject();
    const pids = await busyRun();
    await run.kill();
    await until(() => !pids.some(alive), "the agent's processes to end");
    clean(project);
  });

  await scenario("the interrupted run is marked, kept for review and not rerun", async () => {
    const before = run.agent("run").length;
    const project = await inProject();
    const interrupted = (await runs(project)).at(-1);
    assert.equal(interrupted.state, "failed");
    assert.equal(interrupted.message, "Nagi closed while this was running.");
    assert.equal(interrupted.review, "open");
    await assistant();
    await ui().locator(".build-proposal").getByText(EDIT).waitFor();
    await run.shot("interrupted");
    await sleep(1_500);
    assert.equal(run.agent("run").length, before, "nothing may start by itself");
    clean(project);
    await discard(project);
  });

  await scenario("a damaged database is set aside and the app still opens", async () => {
    await inProject();
    await run.close();
    writeFileSync(join(run.data, "nagi.db"), "not a database");
    for (const file of ["nagi.db-wal", "nagi.db-shm"]) {
      rmSync(join(run.data, file), { force: true });
    }
    await run.start();
    mode = "";
    await ui().locator(".gr").waitFor();
    await ui().locator(".ui-toast").waitFor();
    await run.shot("damaged database");
    const kept = readdirSync(run.data, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name !== "nagi.db")
      .filter((entry) => readFileSync(join(run.data, entry.name)).includes("not a database"));
    assert.equal(kept.length, 1, "the damaged file is kept");
  });
});
