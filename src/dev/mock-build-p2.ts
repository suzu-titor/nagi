/** Made-up queue, files and uploads for the message box of Build. Development only. */
import { emit } from "@tauri-apps/api/event";
import type { MessageQueue, WaitingMessage, WorkPlace } from "../lib/commands/build";
import { type Handlers, id, missing, start } from "./mock-tools";

const FILES = [
  "src/tide.ts",
  "src/tides.ts",
  "src/names.ts",
  "src/harbours/",
  "src/harbours/west-coast.ts",
  "src/harbours/index.ts",
  "test/",
  "test/tide.test.ts",
  "test/names.test.ts",
  "docs/tide rules.md",
  "package.json",
  "README.md",
];

/** `?queue=3` opens with that many messages waiting in the conversation that is looked at. */
const WAITING = [
  "Then add the harbours of the west coast to the table.",
  "Write a test for a tide that turns exactly at midnight.",
  "Check that the names on the map match the table.",
  "Say in the readme which station the numbers come from.",
  "Take the old tide list out.",
];

export function buildP2Handlers(base: Handlers): Handlers {
  const queues = new Map<string, MessageQueue>();
  const uploads = new Map<string, string>();
  const places = new Map<string, WorkPlace | null>();
  let seeds = Number(start.get("queue") ?? 0);

  const queueOf = (threadId: string): MessageQueue => {
    const known = queues.get(threadId);
    if (known) return known;
    const made: MessageQueue = { held: start.has("held"), messages: [] };
    for (const text of WAITING.slice(0, seeds)) made.messages.push(waiting(threadId, text));
    seeds = 0;
    queues.set(threadId, made);
    return made;
  };
  const waiting = (threadId: string, text: string): WaitingMessage => ({
    ...{ id: id("waiting"), threadId, text, context: [], mode: "build" },
    queuedAt: Date.now(),
  });
  const ownerOf = (messageId: string): MessageQueue =>
    [...queues.values()].find((q) => q.messages.some((m) => m.id === messageId)) ?? missing();
  const copy = (q: MessageQueue) => structuredClone(q);
  const tell = (threadId: string) => void emit("queue:changed", { threadId });
  const runsOf = (threadId: string) =>
    base.thread_open?.({ threadId, workspaceId: "" } as never)?.runs ?? [];
  const active = (threadId: string) =>
    runsOf(threadId).find((r) => ["queued", "running", "waiting"].includes(r.state));

  /** Sends the next one as soon as nothing works, as the core does. */
  const next = (threadId: string) => {
    const queue = queueOf(threadId);
    const [first] = queue.messages;
    if (!first || queue.held || active(threadId)) return;
    queue.messages.shift();
    const { text, context, mode } = first;
    const args = { threadId, text, prompt: text, context, earlier: [], provider: "claude" };
    if (mode === "ask") base.ask_start?.({ ...args, target: null } as never);
    else base.agent_start?.({ ...args, permission: "edits" } as never);
    tell(threadId);
    void emit("thread:changed", { threadId, workspaceId: "" });
  };
  setInterval(() => [...queues.keys()].forEach(next), 500);

  return {
    queue_list: ({ threadId }) => copy(queueOf(threadId)),
    queue_add: ({ threadId, text, context, mode }) => {
      queueOf(threadId).messages.push({ ...waiting(threadId, text), context, mode });
      return copy(queueOf(threadId));
    },
    queue_edit: ({ id, text, context }) => {
      const queue = ownerOf(id);
      Object.assign(queue.messages.find((m) => m.id === id) ?? missing(), { text, context });
      return copy(queue);
    },
    queue_remove: ({ id }) => {
      const queue = ownerOf(id);
      queue.messages = queue.messages.filter((m) => m.id !== id);
      return copy(queue);
    },
    queue_send_now: ({ id }) => {
      const queue = ownerOf(id);
      const wanted = queue.messages.find((m) => m.id === id) ?? missing();
      queue.messages = [wanted, ...queue.messages.filter((m) => m.id !== id)];
      queue.held = false;
      const now = active(wanted.threadId);
      if (now) base.agent_cancel?.({ runId: now.id });
      return copy(queue);
    },
    queue_hold: ({ threadId, held }) => {
      queueOf(threadId).held = held;
      return copy(queueOf(threadId));
    },
    run_steer: () => null,
    thread_set_place: ({ threadId, place }) => {
      places.set(threadId, place);
      const thread = base.thread_open?.({ threadId, workspaceId: "" } as never)?.thread;
      return Object.assign(thread ?? missing(), { place });
    },
    files_find: ({ query }) => {
      const words = query.toLowerCase();
      return FILES.filter((path) => path.toLowerCase().includes(words));
    },
    upload_keep: ({ type, data }) => {
      const key = id("upload");
      uploads.set(key, `data:${type};base64,${data}`);
      return { id: key, bytes: Math.floor((data.length * 3) / 4) };
    },
    upload_show: ({ id }) => uploads.get(id) ?? missing(),
  };
}
