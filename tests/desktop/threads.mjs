// Threads from T3 Code: chosen in Settings, read in Build, and carried on with. SIMULATED.
// T3 Code is made up, in a folder that Nagi is told is T3 Code's own.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

const DAY = 86_400_000;

function madeUpThreads(home, folder) {
  mkdirSync(join(home, "userdata"), { recursive: true });
  const file = join(home, "userdata", "statev2.sqlite");
  const t3 = new DatabaseSync(file);
  t3.exec(`
    PRAGMA journal_mode = wal;
    CREATE TABLE projection_projects(project_id TEXT, title TEXT, workspace_root TEXT, deleted_at TEXT);
    CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT, project_id TEXT, title TEXT, created_at TEXT, updated_at TEXT, archived_at TEXT, deleted_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_runs(run_id TEXT, thread_id TEXT, ordinal INTEGER, provider TEXT, status TEXT, completed_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_messages(message_id TEXT, thread_id TEXT, run_id TEXT, role TEXT, created_at TEXT, updated_at TEXT, payload_json TEXT);
  `);
  const add = (table, ...values) =>
    t3.prepare(`INSERT INTO ${table} VALUES(${values.map(() => "?").join()})`).run(...values);
  add("projection_projects", "p", "Harbour", folder, null);
  let at = Date.now() - 3 * DAY;
  const now = () => {
    at += 60_000;
    return new Date(at).toISOString();
  };
  const thread = (id, title, runs, more = {}) => {
    const made = now();
    const table = "orchestration_v2_projection_threads";
    add(table, id, "p", title, made, made, null, null, JSON.stringify(more));
    runs.forEach(([provider, model, asked, ...said], n) => {
      const run = `${id}-${n}`;
      const payload = JSON.stringify({ modelSelection: { model } });
      const done = [provider, "completed", new Date(at + 600_000).toISOString(), payload];
      add("orchestration_v2_projection_runs", run, id, n, ...done);
      for (const [m, text] of [asked, ...said].entries()) {
        const by = { createdBy: m ? "agent" : "user", creationSource: "web", attachments: [] };
        const when = now();
        add(
          "orchestration_v2_projection_messages",
          ...[`${run}-${m}`, id, run, m ? "assistant" : "user", when, when],
          JSON.stringify({ text, ...by }),
        );
      }
    });
  };
  thread("t1", "The tide table", [
    [
      "claudeAgent",
      "some-model",
      "When is high tide?",
      "Looking it up.",
      "High tide is at **noon**.",
    ],
    ["cursor", "other-model", "And low tide?", "Low tide is at six in the evening."],
  ]);
  thread("t2", "Paint the boat", [["codex", "some-model", "Which colour?", "Green."]]);
  thread("t3", "A helper of T3 Code", [["codex", "some-model", "Help.", "Helped."]], {
    lineage: { parentThreadId: "t1", relationshipToParent: "subagent" },
  });
  return { t3, file };
}

part("threads", async ({ run, ui, step }) => {
  const page = () => ui.page();
  const dialog = () => page().getByRole("dialog", { name: "From T3 Code" });
  let project;
  let made;

  await step("Settings offers the threads of T3 Code, while it is open", async () => {
    await run.start({ env: { T3CODE_HOME: join(run.root, "t3") } });
    project = await ui.openSample();
    made = madeUpThreads(join(run.root, "t3"), project.path);
    await page().keyboard.press("Control+,");
    await ui.button("Choose threads…").click();
    await dialog().getByText("The tide table").waitFor();
    assert.equal(await dialog().getByText("A helper of T3 Code").count(), 0);
    await run.shot("choosing");
    await dialog()
      .getByRole("checkbox", { name: /Paint the boat/ })
      .uncheck();
    const before = readFileSync(made.file);
    await ui.button("Bring 1 thread over", dialog()).click();
    await dialog()
      .getByText(/1 thread is in Nagi now/)
      .waitFor();
    await run.shot("brought");
    assert.ok(before.equals(readFileSync(made.file)), "T3 Code's own data is as it was");
    made.t3.close();
    await ui.button("Done", dialog()).click();
    await page().keyboard.press("Escape");
  });

  await step("the thread is in its project in Build, with everything that was said", async () => {
    await ui.layout("Build").click();
    await ui.railRow("The tide table").click();
    const messages = ui.messages();
    await messages.getByText("When is high tide?").waitFor();
    await messages.getByText("noon", { exact: true }).waitFor();
    await messages.getByText("Low tide is at six in the evening.").waitFor();
    await messages.getByText(/Brought over from T3 Code/).waitFor();
    assert.equal(await messages.getByText("No files were changed").count(), 0);
    assert.match(await ui.railSays("The tide table"), /Cursor/);
    assert.equal(run.agent("run").length, 0, "no agent has started");
    await run.shot("in Build");
  });

  await step("a new message goes on from what was said", async () => {
    // Another agent said some of it, so this one gets it only after a yes.
    await ui.button("Share with Claude Code").click();
    await ui.say("Thank you. And tomorrow?");
    await run.shot("going on");
    await ui.lastRun(project.id);
    const { prompt } = run.agent("run").at(-1);
    assert.match(prompt, /high tide\?[\s\S]*noon[\s\S]*six in the evening/);
  });

  await step("it is known after a restart, and does not come twice", async () => {
    await run.close();
    await run.start({ env: { T3CODE_HOME: join(run.root, "t3") } });
    await page().keyboard.press("Control+,");
    await ui.button("Choose threads…").click();
    await dialog().getByText("In Nagi already").waitFor();
    await ui.button("Bring 1 thread over", dialog()).click();
    await dialog()
      .getByText(/1 thread is in Nagi now/)
      .waitFor();
    assert.equal(await dialog().getByText("In Nagi already").count(), 2);
    noProblems(run);
  });
});
