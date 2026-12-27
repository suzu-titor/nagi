// Stands in for Nagi's end of the bridge in check-cli.mjs only. It speaks MCP on
// stdio, holds permission questions until FAKE_HOLD of them wait, and runs
// helpers as further copies of the simulated CLI.
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const lead = process.env.FAKE_ROLE === "lead";
const hold = Number(process.env.FAKE_HOLD ?? 1);
const cli = join(import.meta.dirname, "simulated-claude-cli.mjs");
const reply = (id, result) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
const text = (id, value, isError = false) =>
  reply(id, { content: [{ type: "text", text: value }], isError });
const questions = [];
const helpers = new Map();

function helper(task) {
  const root = dirname(process.env.SIMULATED_AGENT_STOP);
  const cwd = mkdtempSync(join(root, "helper-"));
  const config = join(cwd, "..", `${helpers.size}.mcp.json`);
  writeFileSync(
    config,
    JSON.stringify({
      mcpServers: { nagi: { command: process.execPath, args: [import.meta.filename] } },
    }),
  );
  const args = JSON.parse(process.env.FAKE_BUILD_ARGS);
  const child = spawn(process.execPath, [cli, ...args, "--mcp-config", config], {
    cwd,
    env: { ...process.env, FAKE_ROLE: "helper", FAKE_HOLD: "1" },
    stdio: ["pipe", "ignore", "inherit"],
  });
  const frame = { type: "user", uuid: "first", message: { role: "user", content: task } };
  child.stdin.end(`${JSON.stringify(frame)}\n`);
  return { cwd, done: new Promise((done) => child.once("exit", done)) };
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "tools/list") {
    const more = lead ? ["delegate", "wait_for_helpers", "read_helper", "take_changes"] : [];
    reply(id, { tools: ["approve", ...more].map((name) => ({ name })) });
  } else if (method !== "tools/call") reply(id, {});
  else if (params.name === "approve") {
    questions.push({ id, input: params.arguments.input });
    if (questions.length < hold) return;
    // Latest first, so answers arrive in another order than they were asked.
    for (const q of questions.splice(0).reverse()) {
      text(q.id, JSON.stringify({ behavior: "allow", updatedInput: q.input }));
    }
  } else if (!lead) text(id, "Helpers cannot delegate.", true);
  else if (params.name === "delegate") {
    const task = `task-${helpers.size + 1}`;
    helpers.set(task, helper(params.arguments.task));
    text(id, JSON.stringify({ task_id: task }));
  } else if (params.name === "wait_for_helpers") {
    const codes = await Promise.all(params.arguments.task_ids.map((t) => helpers.get(t).done));
    text(id, JSON.stringify(codes));
  } else if (params.name === "read_helper") {
    const { task_id, path } = params.arguments;
    const part = path
      ? { path, diff: readFileSync(join(helpers.get(task_id).cwd, path), "utf8") }
      : { state: "done", report: "helper done" };
    text(id, JSON.stringify({ task_id, ...part, next_offset: null }));
  } else {
    const from = helpers.get(params.arguments.task_id).cwd;
    for (const file of readdirSync(from)) copyFileSync(join(from, file), file);
    text(id, "taken");
  }
});
