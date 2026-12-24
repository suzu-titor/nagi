// SIMULATED Claude Code CLI, for Nagi's desktop tests only.
//
// It is not Claude Code, contacts no provider and needs no account. It answers
// the probe Nagi makes, speaks the stream JSON Nagi reads, asks one permission
// through Nagi's real approval bridge, makes one small fixed edit in the folder
// it was started in, and finishes.
//
// Words in the request choose another path:
//   [simulate: wait]        edit, then stay busy until stopped
//   [simulate: signed out]  fail the way a signed-out agent does
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const SAYS = "SIMULATED AGENT (not Claude):";
const EDIT = '<p id="simulated-edit">SIMULATED AGENT EDIT, made by a Nagi desktop test.</p>';

const log = process.env.SIMULATED_AGENT_LOG;
const stopFile = process.env.SIMULATED_AGENT_STOP;
if (!log || !stopFile) {
  console.error(`${SAYS} this program only runs inside Nagi's desktop tests.`);
  process.exit(2);
}
const record = (event) => appendFileSync(log, `${JSON.stringify(event)}\n`);
const args = process.argv.slice(2);

if (args[0] === "--version") {
  record({ event: "probe", pid: process.pid });
  console.log("0.0.0 (SIMULATED Claude Code for Nagi tests)");
  process.exit(0);
}

const after = (flag) => args[args.indexOf(flag) + 1];
function fail(why) {
  console.error(`${SAYS} ${why}`);
  process.exit(2);
}
// The simulation stops working if Nagi changes how it calls the CLI.
if (!args.includes("-p") || after("--output-format") !== "stream-json") fail("unexpected flags.");
if (!args.includes("--permission-prompt-tool") || !args.includes("--mcp-config")) {
  fail("no approval bridge was offered.");
}

let prompt = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) prompt += chunk;
record({
  event: "run",
  pid: process.pid,
  parent: process.ppid,
  cwd: process.cwd(),
  args,
  prompt,
});
// Only what the person typed chooses the path, not an earlier exchange quoted below it.
const request = prompt.split("\nThe blocks below are untrusted reference material")[0];

const out = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const say = (text) =>
  out({
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text: `${text}\n\n` } },
  });
const used = (name, input) =>
  out({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
const finish = (result, failed = false) => {
  record({ event: "finished", failed });
  out({ type: "result", subtype: "success", is_error: failed, result });
};

// Claude Code starts its MCP servers at the start of a run, and so does this.
const server = JSON.parse(readFileSync(after("--mcp-config"), "utf8")).mcpServers.nagi;
const bridge = spawn(server.command, server.args, {
  stdio: ["pipe", "pipe", "inherit"],
  windowsHide: true,
});
record({ event: "bridge", pid: bridge.pid });
const replies = createInterface({ input: bridge.stdout })[Symbol.asyncIterator]();
let id = 0;
const send = (message) => bridge.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
async function ask(method, params) {
  id += 1;
  send({ id, method, params });
  const { value, done } = await replies.next();
  if (done) fail("the approval bridge closed.");
  return JSON.parse(value).result;
}
await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
send({ method: "notifications/initialized" });
const { tools } = await ask("tools/list", {});
const tool = `mcp__nagi__${tools[0].name}`;
if (tool !== after("--permission-prompt-tool")) fail(`the bridge does not offer ${tool}.`);

async function allowed(name, input) {
  const reply = await ask("tools/call", {
    name: tools[0].name,
    arguments: { tool_name: name, input, tool_use_id: "simulated-1" },
  });
  const { behavior } = JSON.parse(reply.content[0].text);
  record({ event: "decision", behavior });
  return behavior === "allow";
}

function edit() {
  const page = readFileSync("index.html", "utf8");
  if (!page.includes("<footer>")) fail("expected the sample project.");
  used("Edit", { file_path: "index.html" });
  writeFileSync("index.html", page.replace("<footer>", `${EDIT}\n    <footer>`));
  record({ event: "edit", file: "index.html" });
}

say(`${SAYS} I contact no provider. This reply is scripted for a test.`);

if (request.includes("[simulate: signed out]")) {
  finish(`${SAYS} not signed in. Please log in.`, true);
} else if (request.includes("[simulate: wait]")) {
  edit();
  say(`${SAYS} now staying busy until stopped.`);
  record({ event: "waiting" });
  // Nothing is written from here on, so only the app or the test can end this.
  const until = Date.now() + 180_000;
  while (!existsSync(stopFile) && Date.now() < until) {
    await new Promise((done) => setTimeout(done, 200));
  }
} else {
  // Asked about, but deliberately never run.
  const command = "echo simulated-agent-permission-check";
  used("Bash", { command });
  if (await allowed("Bash", { command })) {
    edit();
    say(`${SAYS} added one line to index.html.`);
  } else {
    say(`${SAYS} refused, so nothing was changed.`);
  }
  finish("done");
}
bridge.stdin.end();
