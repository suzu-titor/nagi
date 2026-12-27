// Checks the simulated CLI itself, with a stand-in for Nagi's end of the bridge.
// Needs no built app: `node --test tests/desktop/check-cli.mjs`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const here = join(import.meta.dirname, "simulated-claude-cli");
const root = mkdtempSync(join(tmpdir(), "nagi-cli-check-"));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

const SHARED = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
const ASK = [
  ...SHARED,
  "--restricted",
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--no-session-persistence",
  "--tools",
  "",
  "--system-prompt",
  "Rules.",
];
const BUILD = [
  ...SHARED,
  "--restricted",
  "--strict-mcp-config",
  "--input-format",
  "stream-json",
  "--replay-user-messages",
  "--permission-mode",
  "acceptEdits",
  "--tools",
  "Read,Edit,Write,Glob,Grep,Bash",
  "--permission-prompt-tool",
  "mcp__nagi__approve",
];
const LEAD = [
  "--allowedTools",
  "mcp__nagi__delegate,mcp__nagi__wait_for_helpers,mcp__nagi__read_helper,mcp__nagi__take_changes",
];

let runs = 0;
function run(args, prompt, { role = "helper", hold = 1 } = {}) {
  runs += 1;
  const folder = join(root, `run-${runs}`);
  const cwd = join(folder, "copy");
  mkdirSync(cwd, { recursive: true });
  const build = args.includes("--permission-mode");
  if (build) {
    writeFileSync(join(cwd, "index.html"), "<title>x</title>\n<footer></footer>\n");
    const bridge = { command: process.execPath, args: [join(here, "fake-bridge.mjs")] };
    writeFileSync(join(folder, "mcp.json"), JSON.stringify({ mcpServers: { nagi: bridge } }));
  }
  const log = join(folder, "log.jsonl");
  const child = spawn(
    process.execPath,
    [
      join(here, "simulated-claude-cli.mjs"),
      ...args,
      ...(build ? ["--mcp-config", join(folder, "mcp.json")] : []),
    ],
    {
      cwd,
      env: {
        ...process.env,
        SIMULATED_AGENT_LOG: log,
        SIMULATED_AGENT_STOP: join(folder, "stop"),
        FAKE_ROLE: role,
        FAKE_HOLD: String(hold),
        FAKE_BUILD_ARGS: JSON.stringify(BUILD),
      },
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const frame = { type: "user", uuid: "first", message: { role: "user", content: prompt } };
  child.stdin.end(build ? `${JSON.stringify(frame)}\n` : prompt);
  return new Promise((done) =>
    child.once("close", (code) => {
      const events = () =>
        readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l));
      done({ code, stdout, stderr, events: events() });
    }),
  );
}
const said = (stdout) =>
  stdout
    .split("\n")
    .filter((l) => l.startsWith('{"type":"stream_event"'))
    .map((l) => JSON.parse(l).event.delta.text)
    .join("");

test("a question cites the ids it was sent, and unknown ones on request", async () => {
  const prompt = "[simulate: unknown citation] Sum up.\n[S1.p1] # Title\n\n[S1.p2] A passage.";
  const { code, stdout } = await run(ASK, prompt);
  assert.equal(code, 0);
  assert.match(stdout.split("\n")[0], /"tools":\[\],"mcp_servers":\[\]/);
  assert.match(said(stdout), /A passage\. \[S1\.p2\]/);
  assert.match(said(stdout), /\[S99\.p99\]/);
});

test("a question with the wrong arguments fails loudly", async () => {
  const wrong = [
    ASK.filter((a) => a !== "--restricted"),
    ASK.filter((a) => a !== "--disable-slash-commands"),
    ASK.map((a) => (a === "" ? "Bash" : a)),
    [...ASK, "--mcp-config", "x.json"],
    [...ASK, "--permission-mode", "acceptEdits"],
    [...ASK, "--model", "other"],
  ];
  for (const args of wrong) {
    const { code, stderr } = await run(args, "Sum up.");
    assert.equal(code, 2, args.join(" "));
    assert.match(stderr, /SIMULATED AGENT/);
  }
});

test("a build may not allow further tools without asking", async () => {
  const { code, stderr } = await run([...BUILD, "--allowedTools", "Bash"], "Change it.");
  assert.equal(code, 2);
  assert.match(stderr, /without asking/);
});

test("garbage and crashes are produced on request", async () => {
  const garbage = await run(ASK, "[simulate: garbage]");
  assert.equal(garbage.code, 0);
  assert.match(garbage.stdout, /this is not JSON/);
  assert.equal((await run(ASK, "[simulate: fail]")).code, 1);
});

test("a build that must ask about files does so before it changes one", async () => {
  const args = BUILD.map((a) => (a === "acceptEdits" ? "manual" : a));
  const { code, events } = await run([...args, "--effort", "high"], "Change it.");
  assert.equal(code, 0);
  const order = events.filter((e) => ["decision", "edit"].includes(e.event));
  assert.deepEqual(
    order.map((e) => e.command ?? e.event),
    ["echo simulated-agent-permission-check", "edit index.html", "edit"],
  );
});

test("a title is refused unless the test wants one", async () => {
  const args = ASK.map((a) => (a === "Rules." ? "You name conversations." : a));
  assert.match((await run(args, "Tides")).stdout, /"is_error":true/);
  assert.equal(said((await run(args, "[simulate: title]")).stdout), "Simulated title");
});

test("a message is repeated once it is read", async () => {
  const { stdout } = await run(BUILD, "[simulate: session]");
  assert.match(stdout.split("\n")[0], /"uuid":"first".*"isReplay":true/);
});

test("two permission questions wait at the same time", async () => {
  const { code, events } = await run(BUILD, "[simulate: two questions]", { hold: 2 });
  assert.equal(code, 0);
  assert.equal(events.filter((e) => e.event === "decision").length, 2);
});

test("a lead runs two helpers at once and takes their changes", { timeout: 60_000 }, async () => {
  const { code, events, stderr } = await run([...BUILD, ...LEAD], "[simulate: delegate]", {
    role: "lead",
  });
  assert.equal(code, 0, stderr);
  const at = (event, name) => events.find((e) => e.event === event && e.name === name).at;
  assert.ok(at("helper-start", "alpha") <= at("helper-end", "beta"));
  assert.ok(at("helper-start", "beta") <= at("helper-end", "alpha"));
  assert.ok(events.filter((e) => e.event === "helper-delegate").every((e) => e.refused));
  const read = events.filter((e) => e.event === "read");
  assert.equal(read.length, 4);
  assert.ok(read.every((e) => !e.refused));
  assert.match(read.find((e) => e.path === "helper-alpha.txt").reply, /SIMULATED helper alpha/);
  assert.deepEqual(events.find((e) => e.event === "lead-files").files.sort(), [
    "helper-alpha.txt",
    "helper-beta.txt",
  ]);
});
