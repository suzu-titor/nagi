/**
 * Messages written while a build works. They wait in the core, which sends them one after the
 * other and keeps them over a restart. Here is only what is shown of them.
 */
import { createEffect, createSignal, onCleanup, onMount, on as when } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { settings } from "../../lib/app-state";
import type { MessageQueue, WaitingMessage } from "../../lib/commands/build";
import { AppError, call, on } from "../../lib/ipc";
import { AI } from "../../lib/prefs/ai";
import { showToast } from "../../ui";
import { inWords } from "./message";
import {
  activeRun,
  chosenProvider,
  flushDraft,
  returnMessage,
  setNotice,
  takeMessage,
  threadId,
} from "./state";

const NONE: MessageQueue = { held: false, messages: [] };
const [queue, setQueue] = createStore<MessageQueue>(structuredClone(NONE));

export { queue };

/** The message being changed, by id. */
export const [editing, setEditing] = createSignal<string | null>(null);

const show = (next: MessageQueue | null) => setQueue(reconcile(next ?? NONE, { key: "id" }));

async function load(id: string | null): Promise<void> {
  if (!id) return void show(null);
  // Nothing waits where the core knows no queue.
  const now = await call("queue_list", { threadId: id }).catch(() => null);
  if (threadId() === id) show(now);
}

/** Keeps the list of the open conversation in step, for as long as its owner is there. */
export function useQueue(): void {
  createEffect(
    when(threadId, (id) => {
      show(null);
      setEditing(null);
      void load(id);
    }),
  );
  onMount(() => {
    const stop = on("queue:changed", (e) => {
      if (e.threadId === threadId()) void load(e.threadId);
    });
    onCleanup(() => void stop.then((end) => end()));
  });
}

/** One change of the list. What went wrong is told, and the list is as the core has it. */
async function change(work: Promise<MessageQueue>): Promise<boolean> {
  const id = threadId();
  try {
    const next = await work;
    if (threadId() === id) show(next);
    return true;
  } catch (e) {
    showToast(inWords(e), { error: true });
    void load(id);
    return false;
  }
}

export const sendNow = (id: string) => change(call("queue_send_now", { id }));
export const removeWaiting = (id: string) => change(call("queue_remove", { id }));
export const editWaiting = (id: string, to: Pick<WaitingMessage, "text" | "context">) =>
  change(call("queue_edit", { id, ...to }));
export const goOn = () => {
  const id = threadId();
  return id ? change(call("queue_hold", { threadId: id, held: false })) : Promise.resolve(false);
};

export type Follow = "queue" | "steer";
/** What Enter does with a message while a build works. With Ctrl it is the other one. */
export const following = (other = false): Follow => {
  const usual = settings()?.ai?.followUp ?? AI.followUp;
  return other ? (usual === "queue" ? "steer" : "queue") : usual;
};

const [following_, setFollowing] = createSignal(false);
/** A message is on its way to the core. */
export const handingOver = following_;

/** Others go first, also in the moment between two builds. */
export const othersFirst = () => queue.messages.length > 0 && !queue.held;

/**
 * Sends what stands in the box while something works: into the work itself, or to wait for its
 * end. When the assistant can't listen, the message waits. When nothing works, it comes back.
 */
export async function followUp(how: Follow): Promise<void> {
  const run = activeRun();
  if (!(run || othersFirst()) || following_()) return;
  setFollowing(true);
  setNotice(null);
  try {
    // Who answers, and with which permissions, is in the draft that the core has.
    await flushDraft();
    const { threadId: id, draft: sent } = await takeMessage();
    const message = { text: sent.text.trim(), context: sent.attachments };
    try {
      const listens = run?.mode === "build" && sent.mode === "build" && run.state !== "queued";
      if (how === "steer" && listens && (await steer(run.id, message))) return;
      const next = await call("queue_add", { threadId: id, ...message, mode: sent.mode });
      if (threadId() === id) show(next);
    } catch (e) {
      returnMessage(id, sent);
      setNotice(inWords(e));
    }
  } catch (e) {
    setNotice(inWords(e));
  } finally {
    setFollowing(false);
  }
}

async function steer(
  runId: string,
  message: Pick<WaitingMessage, "text" | "context">,
): Promise<boolean> {
  try {
    await call("run_steer", { runId, ...message });
    return true;
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    const who = chosenProvider()?.name ?? "The assistant";
    showToast(`${who} can't listen while it works, so your message waits for its turn.`);
    return false;
  }
}
