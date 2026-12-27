// Conversations that go on in one assistant: resumed after a restart, spoken to while they
// work, stopped, waiting in line, asked to choose, cut off, and flooded. The assistant is
// SIMULATED. Everything goes through the commands the message box uses.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";
import { git } from "./suite.mjs";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
/** What the core has to answer for conversations, whatever it is asked. */
const COMMANDS = [
  ...["upload_keep", "upload_show", "thread_set_place", "queue_add", "queue_list", "queue_edit"],
  ...["queue_remove", "queue_send_now", "queue_hold", "run_steer", "run_choose", "thread_rewind"],
  ...["thread_fork", "thread_retitle"],
];

part("sessions", async ({ run, ui, step }) => {
  let project;
  const call = (command, args) => run.app.invoke(command, args);
  const open = (threadId) => call("thread_open", { workspaceId: project.id, threadId });
  const make = async () =>
    (await call("thread_create", { workspaceId: project.id, origin: "build" })).id;
  const send = async (threadId, text, more = {}) =>
    call("agent_start", {
      ...{ threadId, provider: "claude", model: null, effort: null, text, prompt: text },
      ...{ current: text, context: [], earlier: (await open(threadId)).runs.map((r) => r.id) },
      ...{ continueRunId: null, helpers: false, helpersAtOnce: null, permission: null, ...more },
    });
  const last = async (threadId) => (await open(threadId)).runs.at(-1);
  const ended = (threadId, id, state = "done") =>
    until(
      async () => {
        const found = (await open(threadId)).runs.find((r) => r.id === id);
        return found?.state === state && found;
      },
      `a ${state} run`,
      30_000,
    );
  const said = (r) => r.transcript.map((item) => item.text ?? "").join("");
  const sessions = () => run.agent("session");
  /** Starts something that listens, and waits until it does. */
  const listening = async (threadId) => {
    const before = run.agent("waiting").length;
    const id = await send(threadId, "[simulate: steer] Look at the page.");
    await until(() => run.agent("waiting").length > before, "it to listen", 30_000);
    return id;
  };
  const steer = (runId, text) => call("run_steer", { runId, text, context: [] });
  const queue = (threadId, text) =>
    call("queue_add", { threadId, text, context: [], mode: "build" });
  const again = async () => {
    await run.close();
    await run.start();
    await ui.openProject(project.name);
  };

  let talk;
  await step("every command of a conversation is there", async () => {
    await run.start();
    project = await ui.openSample({ copies: false });
    for (const command of COMMANDS) {
      await assert.rejects(
        call(command, {}),
        (error) => !/not found/i.test(error.message),
        command,
      );
    }
  });

  await step("messages go to one process, and a restart picks the conversation up", async () => {
    talk = await make();
    const one = await ended(talk, await send(talk, "[simulate: session] One."));
    const two = await ended(talk, await send(talk, "[simulate: session] Two."));
    assert.equal(said(one), said(two), "the same conversation");
    assert.equal(sessions()[0].by, sessions()[1].by, "the same process");
    assert.deepEqual(one.build.place, { kind: "project" });
    await again();
    const three = await ended(talk, await send(talk, "[simulate: session] Three."));
    assert.equal(said(three), said(one));
    assert.equal(sessions().at(-1).resume, true);
    assert.notEqual(sessions().at(-1).by, sessions()[0].by);
  });

  await step("a message reaches the one at work, while another conversation finishes", async () => {
    const other = await make();
    const id = await listening(talk);
    await ended(other, await send(other, "[simulate: session] Beside it."));
    assert.equal((await last(talk)).state, "running");
    await steer(id, "Use the ferry times.");
    const done = await ended(talk, id);
    assert.match(said(done), /Use the ferry times\./);
    const told = done.transcript.find((item) => item.name === "You said");
    assert.equal(told.detail, "Use the ferry times.");
    await assert.rejects(steer(id, "Too late."), /Queue it instead/);
  });

  await step("a waiting message goes out when its turn comes", async () => {
    const id = await listening(talk);
    const { messages, held } = await queue(talk, "[simulate: session] Next.");
    assert.deepEqual([messages.length, held], [1, false]);
    await steer(id, "Go on.");
    await until(async () => (await last(talk)).text.includes("Next."), "the waiting message");
    await ended(talk, (await last(talk)).id);
    assert.equal((await call("queue_list", { threadId: talk })).messages.length, 0);
  });

  await step("stopping holds what waits, also over a restart", async () => {
    const id = await listening(talk);
    await queue(talk, "[simulate: session] Held.");
    await call("agent_cancel", { runId: id });
    await ended(talk, id, "cancelled");
    const kept = async () => {
      const { messages, held } = await call("queue_list", { threadId: talk });
      return [messages.map((m) => m.text), held];
    };
    assert.deepEqual(await kept(), [["[simulate: session] Held."], true]);
    await again();
    await sleep(1000);
    assert.deepEqual(await kept(), [["[simulate: session] Held."], true]);
    assert.equal((await last(talk)).id, id, "nothing was sent by itself");
    await call("queue_hold", { threadId: talk, held: false });
    await until(async () => (await last(talk)).text.includes("Held."), "the held message");
    await ended(talk, (await last(talk)).id);
  });

  await step("a question with choices waits for the answer", async () => {
    const id = await send(talk, "[simulate: choices] Pick one.");
    const asking = await ended(talk, id, "waiting");
    const [question] = asking.build.choices.questions;
    assert.deepEqual([question.title, question.text], ["Theme", "Which theme?"]);
    const { requestId } = asking.build.choices;
    await assert.rejects(call("run_choose", { runId: id, requestId, answers: {} }));
    const answers = { [question.id]: ["Dark"] };
    await call("run_choose", { runId: id, requestId, answers });
    assert.match(said(await ended(talk, id)), /Selected/);
  });

  await step("one that vanishes says so, and the next message goes on", async () => {
    const id = await send(talk, "[simulate: die] Look.");
    assert.ok((await ended(talk, id, "failed")).message);
    await ended(talk, await send(talk, "[simulate: session] After that."));
    assert.equal(sessions().at(-1).resume, true);
  });

  await step("a flood is cut off", async () => {
    const thread = await make();
    const failed = await ended(thread, await send(thread, "[simulate: flood] Look."), "failed");
    assert.match(failed.message, /more than Nagi can keep/);
  });

  await step("a picture and a file go along", async () => {
    const thread = await make();
    const add = async (name, type, data) => {
      const { id, bytes } = await call("upload_keep", { name, type, data });
      return { kind: type.startsWith("image/") ? "image" : "upload", id, title: name, type, bytes };
    };
    const picture = await add("shot.png", "image/png", PNG);
    const file = await add("times.txt", "text/plain", btoa("Ferry at seven."));
    assert.equal(await call("upload_show", { id: picture.id }), `data:image/png;base64,${PNG}`);
    const text = "[simulate: session] See these.";
    await ended(thread, await send(thread, text, { context: [picture, file] }));
    const { pictures, folders } = sessions().at(-1);
    assert.equal(pictures, 1);
    const own = folders.find((folder) => folder.includes(file.id));
    assert.equal(readFileSync(join(own, "times.txt"), "utf8"), "Ferry at seven.");
    assert.equal(folders.length, 2, "only what this conversation brought");
  });

  await step("a title and a commit message come from an assistant without tools", async () => {
    const thread = await make();
    await assert.rejects(call("thread_retitle", { threadId: thread }), /Send a message first/);
    const text =
      "[simulate: session] [simulate: title] Say when the last ferry leaves the harbour.";
    await ended(thread, await send(thread, text));
    // The first reply of a conversation names it, without anyone asking.
    await until(async () => (await open(thread)).thread.title === "Simulated title", "a title");
    const { title } = await call("thread_retitle", { threadId: thread });
    assert.equal(title, "Simulated title");
    writeFileSync(join(project.path, "times.txt"), "Ferry at seven.\n");
    writeFileSync(join(project.path, ".env"), "KEY=hidden-word\n");
    const words = await call("git_write_message", { threadId: thread, paths: null });
    assert.equal(words, "Say when the ferry leaves");
    const { args, prompt } = run.agent("commit").at(-1);
    assert.equal(args[args.indexOf("--tools") + 1], "");
    assert.ok(prompt.includes("Ferry at seven.") && !prompt.includes("hidden-word"));
    assert.match(git(project.path, "status", "--porcelain"), /times\.txt/);
  });

  await step("nothing in the window went wrong", async () => {
    assert.deepEqual(run.app.errors, []);
  });
});
