// A made-up `codex app-server` for the tests. What a message says decides what happens.
// It writes every request to the file it is given, and never reaches the network.
const { appendFileSync, existsSync } = require("node:fs");
const log = process.argv[2];
const send = (v) => process.stdout.write(`${JSON.stringify(v)}\n`);
const asked = new Map();
let thread = "";
let turn = "";
let turns = 0;
let next = 100;

const ids = () => ({ threadId: thread, turnId: turn });
const item = (when, v) => send({ method: `item/${when}`, params: { ...ids(), item: v } });
const say = (id, delta) =>
  send({ method: "item/agentMessage/delta", params: { ...ids(), itemId: id, delta } });
const end = (status = "completed", error = null) =>
  send({
    method: "turn/completed",
    params: { threadId: thread, turn: { id: turn, status, error } },
  });
const ask = (method, params, then) => {
  asked.set(++next, then);
  send({ id: next, method, params: { ...ids(), ...params } });
};
const limits = (secondary) => ({
  rateLimits: { primary: { usedPercent: 100, resetsAt: 1 }, secondary },
});

function work(text) {
  if (text.includes("[command]")) {
    const it = { id: "cmd", type: "commandExecution", command: "npm test" };
    return ask(
      "item/commandExecution/requestApproval",
      { itemId: "cmd", command: "npm test", cwd: process.cwd() },
      (r) => {
        const ok = r.decision === "accept";
        item("completed", {
          ...it,
          status: ok ? "completed" : "declined",
          exitCode: ok ? 0 : null,
          aggregatedOutput: "ok",
        });
        end();
      },
    );
  }
  const edit = /\[edit (.+?)\]/.exec(text);
  if (edit) {
    const changes = edit[1]
      .split(",")
      .map((path) => ({ path, kind: { type: "add" }, diff: "one\ntwo\n" }));
    const it = { id: "edit", type: "fileChange", changes };
    item("started", it);
    return ask("item/fileChange/requestApproval", { itemId: "edit" }, (r) => {
      item("completed", { ...it, status: r.decision === "accept" ? "completed" : "declined" });
      say("m", r.decision);
      end();
    });
  }
  if (text.includes("[choose]")) {
    const questions = [
      {
        id: "q",
        header: "Colour",
        question: "Which one?",
        options: [{ label: "Red", description: "" }],
      },
    ];
    return ask("item/tool/requestUserInput", { itemId: "c", questions }, (r) => {
      say("m", r.answers.q.answers[0]);
      end();
    });
  }
  const lost = /\[lost (.+?)\]/.exec(text);
  if (lost) {
    const params = { threadId: thread, name: lost[1], status: "failed", error: "It did not start" };
    send({ method: "mcpServer/startupStatus/updated", params });
    send({ method: "mcpServer/startupStatus/updated", params });
    return end();
  }
  if (text.includes("[server]")) {
    const params = {
      serverName: "books",
      mode: "form",
      message: "Order it?",
      requestedSchema: { type: "object", properties: {} },
    };
    return ask("mcpServer/elicitation/request", params, (r) => {
      say("m", r.action);
      end();
    });
  }
  if (text.includes("[wait]")) return say("m", "Waiting.");
  if (text.includes("[die]")) return process.exit(3);
  if (text.includes("[limit]"))
    return end("failed", { message: "Too much", codexErrorInfo: "usageLimitExceeded" });
  if (text.includes("[flood]")) {
    item("started", { id: "cmd", type: "commandExecution", command: "yes" });
    const delta = "y".repeat(4000);
    for (let i = 0; i < 500; i += 1)
      send({
        method: "item/commandExecution/outputDelta",
        params: { ...ids(), itemId: "cmd", delta },
      });
    item("completed", {
      id: "cmd",
      type: "commandExecution",
      command: "yes",
      status: "completed",
      exitCode: 0,
    });
    return end();
  }
  if (text.includes("[helper]")) {
    const agent = {
      id: "agent",
      type: "collabAgentToolCall",
      tool: "spawnAgent",
      prompt: "Look",
      receiverThreadIds: ["child"],
    };
    item("started", agent);
    const it = { id: "sub", type: "commandExecution", command: "dir" };
    send({ method: "item/started", params: { threadId: "child", turnId: "other", item: it } });
    send({
      method: "item/completed",
      params: {
        threadId: "child",
        turnId: "other",
        item: { ...it, status: "completed", exitCode: 0 },
      },
    });
    item("completed", { ...agent, status: "completed" });
    return end();
  }
  say("one", "First.");
  item("completed", { id: "one", type: "agentMessage", text: "First." });
  item("completed", { id: "two", type: "agentMessage", text: "Second." });
  end();
}

require("node:readline")
  .createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params, result } = JSON.parse(line);
    appendFileSync(log, `${line}\n`);
    if (!method) return asked.get(id)?.(result);
    if (method === "initialize") return send({ id, result: {} });
    if (method === "thread/start") {
      thread = `made-${process.pid}`;
      return send({ id, result: { thread: { id: thread } } });
    }
    if (method === "thread/resume") {
      if (existsSync(`${log}.forgot`))
        return send({ id, error: { code: -32600, message: "no rollout found" } });
      thread = params.threadId;
      return send({ id, result: { thread: { id: thread } } });
    }
    if (method === "account/rateLimits/read")
      return send({ id, result: limits({ usedPercent: 100, resetsAt: 4102444800 }) });
    if (method === "turn/interrupt") {
      send({ id, result: {} });
      return end("interrupted");
    }
    if (method === "turn/steer") {
      const said = params.input[0].text;
      if (said.includes("[late]"))
        return send({ id, error: { code: -32600, message: "no active turn to steer" } });
      send({ id, result: { turnId: turn } });
      say("m2", said);
      return end();
    }
    if (method === "turn/start") {
      turns += 1;
      turn = `turn-${turns}`;
      // Something left over from before, which belongs to no turn at work.
      send({
        method: "item/agentMessage/delta",
        params: { threadId: thread, turnId: "old", itemId: "x", delta: "STALE" },
      });
      send({ method: "turn/started", params: { threadId: thread, turn: { id: turn } } });
      send({ id, result: { turn: { id: turn } } });
      work(params.input[0].text);
    }
  });
