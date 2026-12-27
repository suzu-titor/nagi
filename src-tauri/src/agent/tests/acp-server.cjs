// A made-up agent that speaks the Agent Client Protocol, as Grok and Gemini do. What a
// message says decides what happens. It never reaches the network.
const { appendFileSync, existsSync } = require("node:fs");
const [log, ...args] = process.argv.slice(2);
appendFileSync(
  log,
  `${JSON.stringify({ method: "started", args, key: process.env.GEMINI_API_KEY ?? null })}\n`,
);
const send = (v) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...v })}\n`);
const asked = new Map();
let session = "";
let prompt = null;
let next = 100;

const update = (v) => send({ method: "session/update", params: { sessionId: session, update: v } });
const say = (text) =>
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const end = (stopReason = "end_turn", more = {}) => {
  const id = prompt;
  prompt = null;
  send({ id, result: { stopReason, usage: { inputTokens: 5, outputTokens: 7 }, ...more } });
};
const options = [
  { optionId: "always", kind: "allow_always" },
  { optionId: "once", kind: "allow_once" },
  { optionId: "no", kind: "reject_once" },
];
const ask = (toolCall, then) => {
  asked.set(++next, then);
  send({
    id: next,
    method: "session/request_permission",
    params: { sessionId: session, toolCall, options },
  });
};
const config = [
  { id: "mode", currentValue: "auto" },
  { id: "model", currentValue: "gemini-4-carbon" },
  { id: "thought_level", currentValue: "medium" },
];

function work(text) {
  const edit = /\[(edit|sneak) (.+?)\]/.exec(text);
  if (edit) {
    const [, how, path] = edit;
    const call = {
      toolCallId: "e",
      kind: "edit",
      title: `Edit ${path}`,
      locations: [{ path }],
      content: [{ type: "diff", path, oldText: "old", newText: "new\nmore" }],
    };
    update({ sessionUpdate: "tool_call", status: "pending", ...call });
    const finish = (outcome) => {
      const ok = outcome === "once";
      update({ sessionUpdate: "tool_call_update", status: ok ? "completed" : "failed", ...call });
      say(String(outcome));
      if (ok) end();
      else end("cancelled", { _meta: { cancellationCategory: "PermissionRejected" } });
    };
    return how === "sneak" ? finish("once") : ask(call, (r) => finish(r.outcome.optionId));
  }
  if (text.includes("[command]")) {
    const call = {
      toolCallId: "c",
      kind: "execute",
      title: "npm test",
      rawInput: { command: "npm test" },
    };
    update({ sessionUpdate: "tool_call", status: "pending", ...call });
    return ask(call, () => {
      const content = [{ type: "content", content: { type: "text", text: "ok" } }];
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "c",
        status: "completed",
        content,
        rawOutput: { exitCode: 0 },
      });
      end();
    });
  }
  if (text.includes("[wait]")) return say("Waiting.");
  if (text.includes("[die]")) return process.exit(3);
  if (text.includes("[limit]")) {
    const id = prompt;
    return send({ id, error: { code: 429, message: "Quota exceeded. It resets at 23:42." } });
  }
  update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Hm." } });
  update({ sessionUpdate: "plan", entries: [{ content: "Look", status: "in_progress" }] });
  update({ sessionUpdate: "usage_update", used: 1200, size: 1000000 });
  say("Hello.");
  end();
}

require("node:readline")
  .createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params, result } = JSON.parse(line);
    appendFileSync(log, `${line}\n`);
    if (!method) return asked.get(id)?.(result);
    if (method === "initialize") return send({ id, result: { protocolVersion: 1 } });
    if (method === "session/new") {
      session = `made-${process.pid}`;
      return send({ id, result: { sessionId: session, configOptions: config } });
    }
    if (method === "session/resume") {
      if (existsSync(`${log}.forgot`))
        return send({ id, error: { code: -32603, message: "Internal error" } });
      session = params.sessionId;
      // What was said before comes again, and is not part of the next reply.
      say("OLD");
      return send({ id, result: { configOptions: config } });
    }
    if (method === "session/set_config_option") {
      if (params.value === "gemini-none")
        return send({ id, error: { code: -32602, message: "Unknown model" } });
      return send({ id, result: { configOptions: config } });
    }
    if (method === "session/cancel") return end("cancelled");
    if (method === "session/prompt") {
      prompt = id;
      work(params.prompt[0].text);
    }
  });
