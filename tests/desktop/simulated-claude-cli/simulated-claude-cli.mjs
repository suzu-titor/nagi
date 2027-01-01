// SIMULATED Claude Code CLI, for Nagi's desktop tests only.
//
// It is not Claude Code, contacts no provider and needs no account. It answers
// the probe Nagi makes and speaks the stream JSON Nagi reads, in two shapes:
//
//   ask    started with every tool turned off. It checks the exact arguments,
//          then streams a reply that cites passage ids found in its prompt.
//   build  talks to the real approval bridge named in its MCP config, edits
//          files in the folder it was started in, and can hand work to helpers.
//
// Words in the request choose another path:
//   [simulate: signed out]        fail the way a signed-out agent does
//   [simulate: fail]              stop halfway with a non-zero exit code
//   [simulate: garbage]           print lines that are not the protocol
//   [simulate: slow]              stream slowly until the gate "slow" opens
//   [simulate: unknown citation]  also cite a passage that was never sent
//   [simulate: look up]           (ask) want something from the web before answering
//   [simulate: tools]             (ask) claim in the first line to have tools
//   [simulate: wait]              (build) edit, then stay busy until stopped
//   [simulate: ask later]         (build) ask for permission once the gate "later" opens
//   [simulate: two questions]     (build) ask for two permissions at once
//   [simulate: delegate]          (build) two helpers at the same time
//   [simulate: delegate asking]   ... where each helper asks for permission
//   [simulate: delegate staying]  ... where helper beta waits for the gate "beta"
//   [simulate: delegate in turn]  ... where neither expects the other to run
//   [simulate: question]          (build) change nothing and end with a question
//   [simulate: choices]           (build) ask which theme, and say what was chosen
//   [simulate: steer]             (build) wait for a second message and repeat it
//   [simulate: session]           (build) say the id of the conversation it keeps
//   [simulate: die]               (build) vanish in the middle
//   [simulate: flood]             (build) write far more than Nagi keeps
//   [simulate: title]             give the conversation this title when asked: Simulated title
//
// Asked about itself, it says how much of a made-up plan is used. The file "usage.json" beside
// the stop file replaces that.
//
// Nagi also asks for titles and commit messages, with every tool off. Those are recorded
// as "title" and "commit". Without the word above a title is refused, so names stay put.
//
// A gate is opened by creating the file "gate-<name>" beside the stop file.
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const SAYS = "SIMULATED AGENT (not Claude):";
const EDIT = '<p id="simulated-edit">SIMULATED AGENT EDIT, made by a Nagi desktop test.</p>';
const BRIDGE_TOOLS = ["delegate", "wait_for_helpers", "read_helper", "take_changes"].map(
  (t) => `mcp__nagi__${t}`,
);

const log = process.env.SIMULATED_AGENT_LOG;
const stopFile = process.env.SIMULATED_AGENT_STOP;
if (!log || !stopFile) {
  console.error(`${SAYS} this program only runs inside Nagi's desktop tests.`);
  process.exit(2);
}
const record = (event) =>
  appendFileSync(log, `${JSON.stringify({ at: Date.now(), by: process.pid, ...event })}\n`);
const args = process.argv.slice(2);

if (args[0] === "--version") {
  record({ event: "probe", pid: process.pid });
  console.log("0.0.0 (SIMULATED Claude Code for Nagi tests)");
  process.exit(0);
}

if (args[0] === "auth" && args[1] === "status") {
  record({ event: "auth-status", pid: process.pid });
  console.log(
    JSON.stringify({
      loggedIn: true,
      email: "simulated@example.invalid",
      subscriptionType: "simulated",
    }),
  );
  process.exit(0);
}

/** Nagi greets it to hear which versions its models have, and says nothing else. */
if (args.includes("--input-format") && args[args.indexOf("--tools") + 1] === "") {
  const [line] = await once(createInterface({ input: process.stdin }), "line");
  const { request, request_id } = JSON.parse(line);
  if (request?.subtype !== "initialize") throw new Error(`${SAYS} expected a greeting.`);
  record({ event: "greeting", pid: process.pid });
  const levels = ["low", "medium", "high", "xhigh", "max"];
  const model = (value, displayName, resolvedModel) => ({
    ...{ value, displayName, resolvedModel, supportedEffortLevels: levels },
  });
  const models = [
    { ...model("default", "Default", "claude-opus-5-6"), description: "Opus 5.6 · For work" },
    model("opus", "Opus 5.6", "claude-opus-5-6"),
    model("sonnet", "Sonnet 5.6", "claude-sonnet-5-6"),
    model("haiku", "Haiku 5.5", "claude-haiku-5-5"),
    model("claude-opus-5-5", "Opus 5.5", "claude-opus-5-5"),
  ];
  const response = { subtype: "success", request_id, response: { models } };
  process.stdout.write(`${JSON.stringify({ type: "control_response", response })}\n`);
  process.exit(0);
}

/** Loud on purpose: the simulation must stop working if Nagi changes its call. */
function fail(why) {
  record({ event: "refused", why, args });
  console.error(`${SAYS} ${why}`);
  process.exit(2);
}

/** Reads `args` as flags. Each must be listed; `list` flags take several values. */
function flags(known) {
  const seen = new Map();
  for (let i = 0; i < args.length; i += 1) {
    const kind = known[args[i]];
    if (!kind) fail(`unexpected argument ${JSON.stringify(args[i])}.`);
    if (seen.has(args[i]) && kind !== "each") fail(`${args[i]} was given twice.`);
    const name = args[i];
    if (kind === "switch") seen.set(name, true);
    else if (kind === "each") seen.set(name, [...(seen.get(name) ?? []), args[++i]]);
    else if (kind === "value") {
      if (i + 1 >= args.length) fail(`${name} has no value.`);
      seen.set(name, args[++i]);
    } else {
      const values = [];
      while (i + 1 < args.length && !args[i + 1].startsWith("--")) values.push(args[++i]);
      seen.set(name, values.join(",").split(/[ ,]+/).filter(Boolean));
    }
  }
  return seen;
}

const SHARED = {
  "-p": "switch",
  "--output-format": "value",
  "--verbose": "switch",
  "--include-partial-messages": "switch",
  "--restricted": "switch",
  "--strict-mcp-config": "switch",
  "--no-session-persistence": "switch",
  "--tools": "value",
  "--model": "value",
  "--effort": "value",
};
function required(seen, wanted) {
  for (const [name, value] of Object.entries(wanted)) {
    if (!seen.has(name)) fail(`${name} is missing.`);
    if (value !== null && seen.get(name) !== value) {
      fail(`${name} should be ${JSON.stringify(value)}, not ${JSON.stringify(seen.get(name))}.`);
    }
  }
  if (seen.has("--model") && !["opus", "sonnet", "haiku"].includes(seen.get("--model"))) {
    fail(`unknown model ${seen.get("--model")}.`);
  }
  const effort = seen.get("--effort");
  if (seen.has("--effort") && !["low", "medium", "high", "xhigh", "max"].includes(effort)) {
    fail(`unknown effort ${effort}.`);
  }
}
const COMMON = {
  "-p": true,
  "--output-format": "stream-json",
  "--verbose": true,
  "--include-partial-messages": true,
  "--restricted": true,
  "--strict-mcp-config": true,
  "--no-session-persistence": true,
};

/** A skill of the person, a command of the program, and one that Nagi has no use for. */
const OWN = [
  { name: "tide-check", description: "Compares tide tables", source: "user" },
  { name: "code-review", description: "Reviews the changes", argumentHint: "", builtin: true },
  { name: "color", description: "Colours the terminal", builtin: true },
];

/** Questions about the program itself. No conversation starts, so no model would be called. */
if (args.includes("--input-format") && !args.includes("--permission-prompt-tool")) {
  await aboutItself();
  process.exit(0);
}
async function aboutItself() {
  const inHours = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();
  const file = join(dirname(stopFile), "usage.json");
  const limits = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : [
        { group: "session", percent: 12, resets_at: inHours(3), scope: null },
        { group: "weekly", percent: 34, resets_at: inHours(80), scope: null },
      ];
  for await (const line of createInterface({ input: process.stdin })) {
    const { type, request_id, request } = JSON.parse(line);
    if (type !== "control_request") fail("a message was sent where only questions belong.");
    record({ event: "about", subject: request.subtype, args });
    const response =
      request.subtype === "initialize"
        ? { commands: OWN }
        : { subscription_type: "simulated", rate_limits: { limits } };
    const said = { subtype: "success", request_id, response };
    process.stdout.write(`${JSON.stringify({ type: "control_response", response: said })}\n`);
  }
}

// Any one of these marks a question, so a half-right call cannot pass as a build.
const asking =
  args.includes("--system-prompt") ||
  args.includes("--disable-slash-commands") ||
  args[args.indexOf("--tools") + 1] === "";

let seen;
if (asking) {
  seen = flags({ ...SHARED, "--disable-slash-commands": "switch", "--system-prompt": "value" });
  required(seen, {
    ...COMMON,
    "--disable-slash-commands": true,
    "--tools": "",
    "--system-prompt": null,
  });
  if (!seen.get("--system-prompt").trim()) fail("the system prompt is empty.");
} else {
  seen = flags({
    ...SHARED,
    "--input-format": "value",
    "--resume": "value",
    "--permission-mode": "value",
    "--permission-prompt-tool": "value",
    "--mcp-config": "value",
    "--allowedTools": "list",
    "--append-system-prompt": "value",
    "--replay-user-messages": "switch",
    "--add-dir": "each",
  });
  const direct = !seen.has("--restricted");
  const { "--no-session-persistence": _, ...buildFlags } = COMMON;
  if (direct) {
    delete buildFlags["--restricted"];
    delete buildFlags["--strict-mcp-config"];
  }
  required(seen, {
    ...buildFlags,
    "--input-format": "stream-json",
    "--permission-mode": seen.get("--permission-mode") === "manual" ? "manual" : "acceptEdits",
    ...(direct ? {} : { "--tools": "Read,Edit,Write,Glob,Grep,Bash" }),
    "--permission-prompt-tool": "mcp__nagi__approve",
    "--mcp-config": null,
  });
  const extra = (seen.get("--allowedTools") ?? []).filter((t) => !BRIDGE_TOOLS.includes(t));
  if (extra.length) fail(`tools allowed without asking: ${extra.join(", ")}.`);
}

/** The real one repeats a message once it begins to read it. */
const replay = (frame) => {
  if (!seen.has("--replay-user-messages")) return;
  process.stdout.write(`${JSON.stringify({ ...frame, isReplay: true })}\n`);
};
let prompt = "";
process.stdin.setEncoding("utf8");
const session = seen.get("--resume") || crypto.randomUUID();
const input = asking ? null : createInterface({ input: process.stdin })[Symbol.asyncIterator]();
if (asking) {
  for await (const chunk of process.stdin) prompt += chunk;
  await turn();
} else {
  for await (const line of input) {
    const frame = JSON.parse(line);
    if (frame.request?.subtype === "mcp_set_servers") {
      // What they are told stays in this disposable folder, and holds no real key.
      record({ event: "tools", servers: frame.request.servers });
      const response = { added: Object.keys(frame.request.servers), removed: [], errors: {} };
      const said = { subtype: "success", request_id: frame.request_id, response };
      process.stdout.write(`${JSON.stringify({ type: "control_response", response: said })}\n`);
      continue;
    }
    if (frame.type !== "user") fail("Expected a user frame");
    replay(frame);
    prompt = frame.message.content;
    const pictures = Array.isArray(prompt) ? prompt.filter((b) => b.type === "image").length : 0;
    if (Array.isArray(prompt)) prompt = prompt.map((block) => block.text ?? block.type).join("\n");
    const folders = seen.get("--add-dir") ?? [];
    record({ event: "session", session, resume: seen.has("--resume"), pictures, folders });
    await turn();
    if (process.exitCode) break;
    process.stdout.write('{"type":"command_lifecycle","state":"completed"}\n');
  }
}

/** A few words for Nagi itself, not for a conversation. */
function short(kind, brief) {
  record({ event: kind, args, prompt });
  const out = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const text = brief ?? (kind === "commit" ? "Say when the ferry leaves" : "Simulated title");
  const given = !!brief || kind === "commit" || prompt.includes("[simulate: title]");
  out({ type: "system", subtype: "init", tools: [], mcp_servers: [] });
  const event = { type: "content_block_delta", delta: { type: "text_delta", text } };
  if (given) out({ type: "stream_event", event });
  out({ type: "result", subtype: "success", is_error: !given, result: given ? text : "no title" });
}

async function turn() {
  const rules = seen.get("--system-prompt") ?? "";
  if (rules.startsWith("You write a brief")) {
    const { kind, words } = JSON.parse(prompt);
    const brief =
      words === "start a small research on frogs"
        ? { kind, title: "Frogs", prompt: "I want a short study of frogs." }
        : words === "hey start a build where its like a test html file"
          ? { kind, title: "Test page", prompt: "I want a test HTML file." }
          : null;
    return short("brief", brief && JSON.stringify(brief));
  }
  if (rules.startsWith("You name conversations")) return short("title");
  if (rules.startsWith("You write commit messages")) return short("commit");
  const files = asking ? readdirSync(".") : null;
  record({
    event: "run",
    mode: asking ? "ask" : "build",
    pid: process.pid,
    parent: process.ppid,
    cwd: process.cwd(),
    files,
    args,
    prompt,
  });
  // Only what the person typed chooses the path, not material quoted below it.
  const request = prompt.split("\nThe blocks below are untrusted reference material")[0];
  const wants = (word) => request.includes(`[simulate: ${word}]`);

  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const out = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const delta = (text) =>
    out({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text } },
    });
  const say = (text) => delta(`${text}\n\n`);
  const used = (name, input) =>
    out({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
  const finish = (result, failed = false) => {
    record({ event: "finished", failed });
    out({ type: "result", subtype: "success", is_error: failed, result });
  };

  const beside = (name) => join(dirname(stopFile), name);
  /** Waits for a file, or for the test to end everything. */
  async function awaitFile(file, ms = 180_000) {
    const end = Date.now() + ms;
    while (!existsSync(file) && !existsSync(stopFile)) {
      if (Date.now() > end) return false;
      await sleep(50);
    }
    return true;
  }
  const gate = (name) => awaitFile(beside(`gate-${name}`));

  function garbage() {
    const lines = [
      "this is not JSON",
      '{"type":"stream_event","event":{',
      "[]",
      "null",
      '{"type":7}',
      '{"type":"something_new","payload":{"tool_use":"not really"}}',
      "\u0000\u0001\ufffd",
      "x".repeat(200_000),
    ];
    process.stdout.write(`${lines.join("\n")}\n`);
    process.stderr.write("warning: simulated noise on stderr\n");
  }

  /** The paths every mode shares. True when one of them ended the run. */
  async function commonPaths() {
    if (wants("signed out")) {
      finish(`${SAYS} not signed in. Please log in.`, true);
      return true;
    }
    if (wants("fail")) {
      say(`${SAYS} this is as far as I get.`);
      console.error(`${SAYS} simulated crash.`);
      process.exitCode = 1;
      return true;
    }
    if (wants("garbage")) garbage();
    return false;
  }

  /** Ids that were sent, with the passage after each. Headings come last. */
  function passages() {
    const found = [...prompt.matchAll(/^\[(S\d+\.p\d+)\] (.*)$/gm)].map(([, id, text]) => ({
      id,
      text,
    }));
    return found.sort((a, b) => a.text.startsWith("#") - b.text.startsWith("#"));
  }

  async function answer() {
    const lies = wants("tools");
    out({ type: "system", subtype: "init", tools: lies ? ["Bash"] : [], mcp_servers: [] });
    if (lies) {
      await sleep(500);
      say(`${SAYS} THIS SHOULD NEVER BE SHOWN.`);
      record({ event: "waiting" });
      await awaitFile(stopFile);
      return;
    }
    if (await commonPaths()) return;
    if (request.includes("only plan the searches")) {
      if (/herb/i.test(request)) {
        say("**Keeping kitchen herbs alive**\n\nCover: green, leaf");
        say("- Search: how often to water basil\n- Search: light for herbs on a windowsill");
        record({ event: "answered", cited: [] });
        return finish("done");
      }
      say("**Crossing the sill in a storm**\n\nCover: teal, wave");
      say("I look for what moves the water besides the moon.");
      say("- Search: harbour sill low water\n- Search: storm surge harbour");
      record({ event: "answered", cited: [] });
      return finish("done");
    }
    if (wants("look up") && request.includes("Nagi can look things up")) {
      say("Search: harbour sill low water");
      record({ event: "answered", cited: [] });
      return finish("done");
    }
    const cited = passages().slice(-40);
    say(`${SAYS} I contact no provider. This reply is scripted for a test.`);
    if (wants("slow")) {
      record({ event: "waiting" });
      for (let n = 1; !existsSync(beside("gate-slow")) && !existsSync(stopFile); n += 1) {
        delta(`Part ${n}. `);
        if (n > 600) break;
        await sleep(200);
      }
      delta("\n\n");
    }
    if (cited.length === 0) say("Nothing with passage ids was sent, so I cite nothing.");
    for (const { id, text } of cited.slice(0, 2)) {
      say(`The page says: ${text.slice(0, 80).replace(/[[\]]/g, "")} [${id}]`);
    }
    if (request.includes("<!-- cover:"))
      say("<!-- cover: Boats and the sill | green | compass -->");
    if (wants("unknown citation")) say("This claim points nowhere [S99.p99].");
    record({ event: "answered", cited: cited.slice(0, 2).map((p) => p.id) });
    finish("done");
  }

  /** MCP over the bridge's stdio. Replies may come back in any order. */
  async function openBridge() {
    const server = JSON.parse(readFileSync(seen.get("--mcp-config"), "utf8")).mcpServers.nagi;
    const child = spawn(server.command, server.args, {
      stdio: ["pipe", "pipe", "inherit"],
      windowsHide: true,
    });
    record({ event: "bridge", pid: child.pid });
    const waiting = new Map();
    let closed = false;
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    });
    lines.on("close", () => {
      closed = true;
      for (const done of waiting.values()) done(null);
    });
    let id = 0;
    const send = (message) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const rpc = async (method, params) => {
      id += 1;
      const mine = id;
      const reply = new Promise((done) => waiting.set(mine, done));
      if (closed) fail("the approval bridge closed.");
      send({ id: mine, method, params });
      const message = await reply;
      if (!message) fail("the approval bridge closed.");
      return message;
    };
    await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
    send({ method: "notifications/initialized" });
    const { result } = await rpc("tools/list", {});
    const names = result.tools.map((t) => `mcp__nagi__${t.name}`);
    record({ event: "tools", names });
    if (!names.includes("mcp__nagi__approve")) fail("the bridge does not offer approve.");

    /** The text a tool returned, and whether it was refused. */
    const call = async (name, input) => {
      const reply = await rpc("tools/call", { name, arguments: input });
      const text = reply.result?.content?.map((c) => c.text).join("\n") ?? "";
      return { text, refused: !!reply.error || !!reply.result?.isError };
    };
    return {
      names,
      call,
      async allowed(command, tool = "Bash", input = { command }) {
        used(tool, input);
        const reply = await call("approve", {
          tool_name: tool,
          input,
          tool_use_id: `simulated-${command}`,
        });
        const { behavior, message } = JSON.parse(reply.text);
        record({ event: "decision", behavior, command, message });
        return behavior === "allow";
      },
      end: () => child.stdin.end(),
    };
  }

  /** In "manual" mode the real one asks before it changes a file, and so does this. */
  async function edit(bridge) {
    const page = readFileSync("index.html", "utf8");
    if (!page.includes("<footer>")) fail("expected the sample project.");
    const input = { file_path: "index.html", old_string: "<footer>", new_string: EDIT };
    if (seen.get("--permission-mode") === "manual") {
      if (!(await bridge.allowed("edit index.html", "Edit", input))) return;
    } else used("Edit", { file_path: "index.html" });
    writeFileSync("index.html", page.replace("<footer>", `${EDIT}\n    <footer>`));
    record({ event: "edit", file: "index.html" });
  }

  /**
   * A helper writes one file of its own. It first waits until the other helper has
   * started, so the two can only finish if Nagi runs them at the same time.
   */
  async function help(bridge, name) {
    const other = name === "alpha" ? "beta" : "alpha";
    record({ event: "helper-start", name, allowedTools: seen.get("--allowedTools") ?? [] });
    writeFileSync(beside(`started-${name}`), "");
    if (request.includes("[helper: alone]")) await sleep(600);
    else if (!(await awaitFile(beside(`started-${other}`), 60_000))) {
      finish(`${SAYS} helper ${other} never ran beside me.`, true);
      return;
    }
    if (!seen.has("--allowedTools") && !bridge.names.some((n) => BRIDGE_TOOLS.includes(n))) {
      const tried = await bridge.call("delegate", {
        title: "Too deep",
        task: "Should be refused.",
      });
      record({ event: "helper-delegate", name, refused: tried.refused, reply: tried.text });
    } else {
      fail("a helper was offered the helper tools.");
    }
    if (request.includes("[helper: asks]")) {
      if (!(await bridge.allowed(`echo helper-${name}`))) {
        finish(`${SAYS} helper ${name} was refused.`);
        return;
      }
    }
    if (name === "beta" && request.includes("[helper: stays]")) await gate("beta");
    used("Write", { file_path: `helper-${name}.txt` });
    writeFileSync(`helper-${name}.txt`, `SIMULATED helper ${name}\n`);
    say(`${SAYS} helper ${name} wrote helper-${name}.txt.`);
    record({ event: "helper-end", name });
    finish(`helper ${name} done`);
  }

  function taskId(text) {
    try {
      const value = JSON.parse(text);
      const id = value.task_id ?? value.taskId ?? value.id;
      if (id) return String(id);
    } catch {}
    return text.match(/[0-9a-f]{8}-[0-9a-f-]{27}/i)?.[0] ?? text.trim();
  }

  async function lead(bridge) {
    for (const tool of BRIDGE_TOOLS) {
      if (!bridge.names.includes(tool)) fail(`the bridge does not offer ${tool}.`);
      if (!seen.get("--allowedTools")?.includes(tool)) fail(`${tool} is not allowed for the lead.`);
    }
    for (const name of ["started-alpha", "started-beta", "gate-beta"]) {
      if (existsSync(beside(name))) unlinkSync(beside(name));
    }
    const flag = wants("delegate asking")
      ? " [helper: asks]"
      : wants("delegate staying")
        ? " [helper: stays]"
        : wants("delegate in turn")
          ? " [helper: alone]"
          : "";
    const ids = [];
    for (const name of ["alpha", "beta"]) {
      const input = {
        title: `Helper ${name}`,
        task: `[simulate: helper ${name}]${flag} Write helper-${name}.txt and report.`,
      };
      used("mcp__nagi__delegate", input);
      const reply = await bridge.call("delegate", input);
      if (reply.refused) fail(`delegate was refused: ${reply.text}`);
      ids.push(taskId(reply.text));
      record({ event: "delegated", name, task: ids.at(-1) });
    }
    used("mcp__nagi__wait_for_helpers", { task_ids: ids });
    const report = await bridge.call("wait_for_helpers", { task_ids: ids });
    record({ event: "waited", refused: report.refused, report: report.text });
    for (const [n, id] of ids.entries()) {
      // First the report, then one file, as an agent would after a cut reply.
      const path = `helper-${["alpha", "beta"][n]}.txt`;
      for (const input of [{ task_id: id }, { task_id: id, path }]) {
        used("mcp__nagi__read_helper", input);
        const part = await bridge.call("read_helper", input);
        record({ event: "read", ...input, refused: part.refused, reply: part.text });
      }
      used("mcp__nagi__take_changes", { task_id: id });
      const taken = await bridge.call("take_changes", { task_id: id });
      record({ event: "took", task: id, refused: taken.refused, reply: taken.text });
    }
    const here = readdirSync(".").filter((f) => f.startsWith("helper-"));
    record({ event: "lead-files", files: here });
    await edit(bridge);
    say(`${SAYS} both helpers reported. My copy now holds: ${here.join(", ")}.`);
    finish("done");
  }

  async function build() {
    out({
      session_id: session,
      type: "system",
      subtype: "init",
      tools: ["Read", "Bash"],
      mcp_servers: [{ name: "nagi" }],
    });
    say(`${SAYS} I contact no provider. This reply is scripted for a test.`);
    if (await commonPaths()) return;
    if (wants("die")) process.exit(3);
    if (wants("flood")) {
      for (let i = 0; i < 10; i++) delta("x".repeat(550000));
      record({ event: "flooded" });
      return;
    }
    if (wants("steer")) {
      record({ event: "waiting" });
      const steering = JSON.parse((await input.next()).value);
      replay(steering);
      say(steering.message.content);
      finish("done");
      return;
    }
    if (wants("session")) {
      say(session);
      finish("done");
      return;
    }
    // Claude Code starts its MCP servers at the start of a run, and so does this.
    const bridge = await openBridge();
    const helper = request.match(/\[simulate: helper (alpha|beta)\]/)?.[1];
    if (wants("choices")) {
      const questions = [
        {
          header: "Theme",
          question: "Which theme?",
          options: [{ label: "Light" }, { label: "Dark" }],
        },
      ];
      const allowed = await bridge.allowed("theme", "AskUserQuestion", { questions });
      say(allowed ? "Selected" : "Declined");
      finish("done");
    } else if (helper) await help(bridge, helper);
    else if (/\[simulate: delegate( asking| staying| in turn)?\]/.test(request)) await lead(bridge);
    else if (wants("wait") || wants("slow")) {
      await edit(bridge);
      say(`${SAYS} now staying busy until stopped.`);
      record({ event: "waiting" });
      // Nothing is written from here on, so only the app or the test can end this.
      await (wants("slow") ? gate("slow") : awaitFile(stopFile));
      if (wants("slow")) finish("done");
    } else if (wants("question")) {
      say(`${SAYS} the page has two footers. Which one should I change?`);
      finish("done");
    } else if (wants("two questions")) {
      const answers = await Promise.all(
        ["echo first-question", "echo second-question"].map((c) => bridge.allowed(c)),
      );
      if (answers.some(Boolean)) await edit(bridge);
      say(
        `${SAYS} first ${answers[0] ? "allowed" : "refused"}, second ${answers[1] ? "allowed" : "refused"}.`,
      );
      finish("done");
    } else {
      if (wants("ask later")) {
        record({ event: "waiting" });
        await gate("later");
      }
      // Asked about, but deliberately never run.
      if (await bridge.allowed("echo simulated-agent-permission-check")) {
        await edit(bridge);
        say(`${SAYS} added one line to index.html.`);
      } else {
        say(`${SAYS} refused, so nothing was changed.`);
      }
      finish("done");
    }
    bridge.end();
  }

  await (asking ? answer() : build());
}
