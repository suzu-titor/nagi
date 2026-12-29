// An agent for Build that costs nothing and needs no account. It speaks the Agent Client
// Protocol on stdio. It is not a real assistant: it shows that Build handles what it is sent.
//
// Words in a message choose what it does, in this order:
//   ask first    asks whether it may, before it writes
//   ask to run   asks whether it may run a command, before it writes
//   write <file> writes a line to the file, and reports the change. A file ending in .html becomes
//                a small page that works, and gets one more herb each time
//   env          says which of Nagi's and Build's names it can see in its environment
//   research     asks Nagi's Research with its tool, and says what came back
//   hold         goes on until it is stopped
//   read files   says what the files that go along contain
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const log = process.env.SIMULATED_ACP_LOG ?? process.argv[2];
const note = (event, more = {}) =>
  log && appendFileSync(log, `${JSON.stringify({ event, ...more })}\n`);
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

const waiting = new Map();
let asked = 0;
const ask = (method, params) =>
  new Promise((done) => {
    const id = `agent-${++asked}`;
    waiting.set(id, done);
    send({ id, method, params });
  });

const HERBS = ["Basil", "Mint", "Thyme", "Sage", "Dill", "Chives"];
const page = (many) => {
  const herbs = HERBS.slice(0, many).map(
    (name) => `      <li><label><input type="checkbox"> ${name}</label></li>`,
  );
  return `<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <title>Herbs</title>
  <body>
    <h1>Herbs</h1>
    <ul>
${herbs.join("\n")}
    </ul>
    <p id="count">0 of ${herbs.length} watered</p>
    <script>
      const boxes = [...document.querySelectorAll("input")];
      const count = document.querySelector("#count");
      addEventListener("change", () => {
        const done = boxes.filter((box) => box.checked).length;
        count.textContent = \`\${done} of \${boxes.length} watered\`;
      });
    </script>
  </body>
</html>
`;
};
/** What the file is after the turn. */
const written = (file, before) =>
  /\.html$/.test(file)
    ? page(before === null ? 3 : (before.match(/type="checkbox"/g)?.length ?? 2) + 1)
    : `${before ?? ""}Written by the simulated agent.\n`;

const sessions = new Map();
const MODELS = {
  availableModels: [
    { modelId: "simulated-small", name: "Simulated small" },
    { modelId: "simulated-large", name: "Simulated large" },
  ],
  currentModelId: "simulated-small",
};

/** Calls one tool of an MCP server on stdio, as an agent does. */
function callTool({ command, args = [], env = [] }, cwd, name, input) {
  return new Promise((done) => {
    const all = Object.fromEntries(env.map((one) => [one.name, one.value]));
    const child = spawn(command, args, { cwd, env: { ...process.env, ...all }, windowsHide: true });
    const say = (message) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const finish = (text) => {
      child.kill();
      done(text);
    };
    child.on("error", (error) => done(String(error)));
    createInterface({ input: child.stdout }).on("line", (line) => {
      const { id, result, error } = JSON.parse(line);
      if (id === 1) {
        say({ method: "notifications/initialized" });
        say({ id: 2, method: "tools/list" });
      } else if (id === 2) {
        note("tools", { names: result.tools.map((tool) => tool.name) });
        say({ id: 3, method: "tools/call", params: { name, arguments: input } });
      } else if (id === 3) finish(error?.message ?? result.content.map((c) => c.text).join("\n"));
    });
    const clientInfo = { name: "simulated", version: "1" };
    const params = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo };
    say({ id: 1, method: "initialize", params });
  });
}

async function prompt(id, { sessionId, prompt: parts }) {
  const session = sessions.get(sessionId);
  const said = parts.map((part) => part.text ?? part.resource?.text ?? "");
  // The service puts instructions of its own around what the person said, each in a block.
  const whole = said.join("\n");
  const asked = /<user_request>\n([\s\S]*?)\n<\/user_request>/.exec(whole)?.[1];
  const text = (asked ?? whole.replace(/<(\w+)>\n?[\s\S]*?<\/\1>\n*/g, "")).trim();
  // Said once, with the first message.
  const told = whole.includes("Nagi shows a page of the project to the person by itself");
  note("prompt", { text, cwd: session.cwd, parts: parts.map((part) => part.type), told });
  const update = (body) => send({ method: "session/update", params: { sessionId, update: body } });
  const say = (words) =>
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: words } });
  session.stopped = false;

  const file = /\bwrite ([\w./-]+)/.exec(text)?.[1];
  if (file) {
    const path = join(session.cwd, file);
    const before = existsSync(path) ? readFileSync(path, "utf8") : null;
    const after = written(file, before);
    const toolCallId = `write-${Date.now()}`;
    const call = { toolCallId, title: `Write ${file}`, kind: "edit", locations: [{ path }] };
    const runs = text.includes("ask to run");
    if (runs || text.includes("ask first")) {
      const options = [
        { optionId: "yes", name: "Allow", kind: "allow_once" },
        { optionId: "no", name: "Reject", kind: "reject_once" },
      ];
      const { outcome } = await ask("session/request_permission", {
        ...{ sessionId, options },
        toolCall: runs
          ? {
              toolCallId: `run-${Date.now()}`,
              title: "npm install",
              kind: "execute",
              status: "pending",
            }
          : { ...call, status: "pending" },
      });
      note("answer", { outcome });
      if (outcome?.optionId !== "yes") {
        say("I left the file alone.");
        return send({ id, result: { stopReason: "end_turn" } });
      }
    }
    update({ sessionUpdate: "tool_call", ...call, status: "in_progress" });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, after);
    const content = [{ type: "diff", path, oldText: before, newText: after }];
    update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", content });
    say(`I wrote ${file}.`);
  }
  if (/\benv\b/.test(text)) {
    const names = Object.keys(process.env).filter((name) => /^(NAGI|T3|VITE)/i.test(name));
    note("env", { names });
    say(`I can see: ${names.join(", ") || "nothing of Nagi's"}.`);
  }
  if (/\bresearch\b/.test(text)) {
    const server = session.servers.find((one) => one.name === "nagi");
    note("servers", { names: session.servers.map((one) => one.name) });
    const input = { question: "What does the sample say?" };
    const got = server && (await callTool(server, session.cwd, "research", input));
    note("called", { text: got ?? null });
    say(got ?? "I have no such tool.");
  }
  if (/\bread files\b/.test(text)) {
    const paths = [...text.matchAll(/[A-Z]:\\[^"'\n)\]]+?\.(?:md|txt)/g)].map(([path]) => path);
    // Short ones are in the message itself.
    const within = [...whole.matchAll(/<attached_file>\n([\s\S]*?)\n<\/attached_file>/g)];
    const read = [
      ...within.map(([, words]) => words),
      ...[...new Set(paths)].map((path) => readFileSync(path, "utf8")),
    ];
    note("read", { paths, read });
    say(read.length ? `I read ${read.length} of them.` : "I found no files.");
  }
  if (/\bhold\b/.test(text)) {
    say("I am at it.");
    while (!session.stopped) await new Promise((next) => setTimeout(next, 50));
    note("stopped");
    return send({ id, result: { stopReason: "cancelled" } });
  }
  if (!file) say("Done, as the simulated agent does it.");
  send({ id, result: { stopReason: "end_turn" } });
}

function start({ cwd, mcpServers = [] }, sessionId) {
  sessions.set(sessionId, { cwd, servers: mcpServers, stopped: false });
  note("session", { cwd, servers: mcpServers.map((one) => one.name) });
}

const answers = {
  initialize: () => ({
    protocolVersion: 1,
    agentInfo: { name: "simulated", title: "Simulated agent", version: "1.0.0" },
    agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
    authMethods: [],
  }),
  "session/new": (params) => {
    const sessionId = `simulated-${process.pid}-${sessions.size + 1}`;
    start(params, sessionId);
    return { sessionId, models: MODELS };
  },
  "session/load": (params) => {
    start(params, params.sessionId);
    return { models: MODELS };
  },
  "session/set_model": () => ({}),
  "session/set_mode": () => ({}),
};

createInterface({ input: process.stdin }).on("line", async (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (method === undefined) {
    waiting.get(id)?.(result ?? {});
    waiting.delete(id);
  } else if (method === "session/prompt") await prompt(id, params);
  else if (method === "session/cancel") {
    const session = sessions.get(params.sessionId);
    if (session) session.stopped = true;
  } else if (id !== undefined) {
    const answer = answers[method];
    if (answer) send({ id, result: answer(params) });
    else send({ id, error: { code: -32601, message: `No ${method} here.` } });
  }
});
process.stdin.on("end", () => process.exit(0));
note("started", { pid: process.pid });
