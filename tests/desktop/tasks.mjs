// Builds that start by themselves: by hand, at their time, missed while Nagi was closed,
// waiting for permission and for the plan's limit. The assistant is SIMULATED.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";

part("tasks", async ({ run, ui, step }) => {
  let project;
  const call = (command, args) => run.app.invoke(command, args);
  const save = (more = {}) =>
    call("task_save", {
      plan: {
        ...{ id: null, workspaceId: project.id, title: "", text: "[simulate: session] Look." },
        ...{ provider: "claude", model: null, effort: null, fast: false, permission: null },
        ...{ place: { kind: "copy" }, when: { kind: "every", minutes: 60 }, sameThread: false },
        ...more,
      },
    });
  const task = async (id) => (await call("task_list")).find((t) => t.id === id);
  const reaches = (id, state, ms = 30_000) =>
    until(
      async () => {
        const found = await task(id);
        return found?.last?.state === state && found;
      },
      `the task to be ${state}`,
      ms,
    );
  const builds = () => run.agent("run").length;

  await step("run now makes a conversation, and the next time goes on in it", async () => {
    await run.start();
    project = await ui.openSample({ copies: false });
    const { id, nextAt, title } = await save({ sameThread: true });
    assert.equal(title, "[simulate: session] Look.");
    await call("task_run", { id });
    const once = await reaches(id, "done");
    assert.equal(once.nextAt, nextAt, "its own time stays");
    await call("task_run", { id });
    await until(() => run.agent("session").length === 2, "the second build", 30_000);
    const twice = await reaches(id, "done");
    assert.equal(twice.last.threadId, once.last.threadId);
    const open = { workspaceId: project.id, threadId: once.last.threadId };
    const { thread, runs } = await call("thread_open", open);
    assert.deepEqual([thread.origin, runs.length], ["build", 2]);
    assert.deepEqual(runs[0].build.place, { kind: "copy" });
    const [used, ...others] = await call("usage_counts", { days: 7 });
    assert.deepEqual([used.messages, used.workspaceId, others.length], [2, project.id, 0]);
    await call("task_delete", { id });
  });

  await step("it starts by itself at its time, and only once", async () => {
    const before = builds();
    const { id } = await save({ when: { kind: "once", at: Date.now() + 3000 } });
    const done = await reaches(id, "done", 40_000);
    assert.equal(done.nextAt, null);
    await sleep(11_000);
    assert.equal(builds(), before + 1);
    await call("task_delete", { id });
  });

  await step("a build of a task waits for a yes as any other does", async () => {
    const text = "[simulate: ask later] Change it.";
    const { id } = await save({ text, permission: "all" });
    await call("task_run", { id });
    run.open("later");
    await reaches(id, "waiting");
    await assert.rejects(call("task_run", { id }), /not done yet/);
    const { runs } = await call("thread_open", {
      workspaceId: project.id,
      threadId: (await task(id)).last.threadId,
    });
    await call("agent_cancel", { runId: runs[0].id });
    await reaches(id, "cancelled");
    await call("task_delete", { id });
  });

  await step("a time that passed while Nagi was closed is offered, not made up for", async () => {
    const before = builds();
    const { id } = await save({
      title: "Read the tide",
      when: { kind: "once", at: Date.now() + 6000 },
    });
    await run.close();
    await sleep(6500);
    await run.start();
    const page = run.app.ui;
    await page.getByText("“Read the tide” was due while Nagi was closed").waitFor();
    await sleep(11_000);
    assert.equal(builds(), before, "nothing started by itself");
    assert.ok((await task(id)).missedAt);
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "Scheduled tasks", exact: true }).last().click();
    const row = page.getByRole("listitem", { name: "Read the tide" });
    await row.getByText(/It was due today/).waitFor();
    await run.shot("missed");
    await row.getByRole("button", { name: "Run now", exact: true }).click();
    assert.equal((await reaches(id, "done")).missedAt, null);
    await row.getByRole("button", { name: /^Finished today/ }).click();
    await ui.messages().getByText("Look.").first().waitFor();
    await run.shot("its-conversation");
    await call("task_delete", { id });
  });

  await step("a used-up plan makes it wait until the limit starts anew", async () => {
    const usage = join(run.root, "usage.json");
    const resets = new Date(Date.now() + 25_000).toISOString();
    writeFileSync(
      usage,
      JSON.stringify([{ group: "session", percent: 100, resets_at: resets, scope: null }]),
    );
    await call("usage_limits", { again: true });
    const before = builds();
    const { id } = await save();
    const held = await call("task_run", { id });
    assert.ok(held.waitsUntil > Date.now());
    assert.equal(builds(), before);
    rmSync(usage);
    await call("usage_limits", { again: true });
    assert.equal((await reaches(id, "done", 60_000)).waitsUntil, null);
    await call("task_delete", { id });
  });
});
