// What was there before this Build goes on in it: conversations of Nagi's earlier Build, and tasks
// at a time of their own. It needs the service (`vendor/t3code/build.mjs`), or its folder in
// NAGI_BUILD_DIR.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { until } from "./app.mjs";
import { build, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";

needsBuild();

part("t3-older", async ({ run, ui, step }) => {
  const b = build(run);
  let project;

  await step("the database of Build is made ready before anybody opens it", async () => {
    await b.start({ env: { NAGI_BUILD_AHEAD: "0" } });
    await run.app.openSample();
    const saved = join(run.data, "build", "nagi.json");
    const ready = () =>
      existsSync(saved) && JSON.parse(readFileSync(saved, "utf8")).prepared !== null;
    await until(ready, "the database", 90_000);
    // Only that: nothing goes on running.
    assert.equal((await run.app.invoke("t3_status")).state, "off");
  });

  await step("conversations of the earlier Build come in once, with their words", async () => {
    project = (await run.app.invoke("workspace_list")).find((one) => one.path);
    const db = new DatabaseSync(join(run.data, "nagi.db"));
    const thread = db.prepare(
      `INSERT INTO threads(id, workspace_id, title, origin, settled_at, created_at, updated_at)
       VALUES (?, ?, ?, 'build', ?, ?, ?)`,
    );
    const message = db.prepare(
      `INSERT INTO agent_runs(id, thread_id, workspace_id, mode, provider, text, prompt, state,
         transcript, queued_at, ended_at) VALUES (?, ?, ?, 'build', 'claude', ?, ?, 'done', ?, ?, ?)`,
    );
    const at = Date.now() - 86_400_000;
    for (const [id, title, settled] of [
      ["older-open", "Tide table", null],
      ["older-settled", "First sketch", at],
    ]) {
      thread.run(id, project.id, title, settled, at, at);
      const said = JSON.stringify([{ kind: "text", text: `The answer about ${title}.` }]);
      message.run(`run-${id}`, id, project.id, `Please make ${title}.`, "not shown", said, at, at);
    }
    db.close();
    await ui.layout("Build").click();
    const found = async (title) => (await b.threads()).filter((one) => one.title === title);
    await until(async () => (await found("First sketch")).length === 1, "both to be there", 90_000);
    const [open] = await found("Tide table");
    assert.equal(open.settled, false);
    assert.equal(open.workspaceId, project.id);
    await b.thread((await found("First sketch"))[0].id, (one) => one.settled);
    await run.app.invoke("t3_go", { threadId: open.id });
    const page = await b.shown();
    await page.getByText("The answer about Tide table.").first().waitFor();
    assert.equal(await page.getByText("not shown").count(), 0);
    await run.shot("an older conversation");
    // It can be gone on with, by an agent that is here.
    await run.app.invoke("t3_add", {
      ...{ threadId: open.id, message: "write more.md", attachments: [] },
    });
    await b.thread(open.id, (one) => one.state === "done");
    assert.ok(existsSync(join(project.path, "more.md")));
  });

  await step("a task starts its conversation in Build, and leads to it", async () => {
    const plan = {
      ...{ id: null, workspaceId: project.id, title: "Morning look", text: "write morning.md" },
      ...{ provider: "claude", model: null, effort: null, fast: null, permission: "auto" },
      ...{ place: { kind: "project" }, when: { kind: "every", minutes: 600 }, sameThread: false },
    };
    const { id } = await run.app.invoke("task_save", { plan });
    await run.app.invoke("task_run", { id });
    const last = async () =>
      (await run.app.invoke("task_list")).find((one) => one.id === id)?.last ?? null;
    await until(async () => (await last())?.state === "done", "the task to be done", 60_000);
    const thread = await b.thread((await last()).threadId);
    assert.equal(thread.title, "Morning look");
    assert.ok(existsSync(join(project.path, "morning.md")));
  });
});
