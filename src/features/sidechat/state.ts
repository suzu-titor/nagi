/**
 * Side chats, by the conversation they stand beside. They live here and not in the state of the
 * open conversation, so that one can answer while the other works.
 */
import { createSignal } from "solid-js";
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import { workspace } from "../../lib/app-state";
import type { AgentEvent, AgentProvider, Thread, ThreadContent } from "../../lib/contracts";
import { onFlush } from "../../lib/flush";
import { AppError, call, on } from "../../lib/ipc";
import {
  applyEvent,
  type Choice,
  canUse,
  chosenModel,
  chosenProvider,
  conversation,
  emptyDraft,
  loadProviders,
  providers,
  threadId,
  unready,
} from "../conversation/state";
import { isActive, nextTurn } from "../conversation/turn";
import { mainAsItIs, quote } from "./about";

interface Beside {
  list: Thread[];
  /** Null is one that nobody has written in yet. */
  open: string | null;
  /** Written before there was a side chat to keep it. */
  loose: string;
}

const [besides, setBesides] = createStore<Record<string, Beside>>({});
const [chats, setChats] = createStore<Record<string, ThreadContent>>({});
const [picked, setPicked] = createStore<Record<string, Pick<Choice, "provider" | "model">>>({});
export const [problem, setProblem] = createSignal<string | null>(null);
export const [sendingSide, setSendingSide] = createSignal(false);
/** Changes when the box should get the keyboard. */
export const [wanted, setWanted] = createSignal(0);

const inWords = (e: unknown) =>
  e instanceof AppError ? e.message : "That didn't work. Try once more.";
const beside = (): Beside | undefined => besides[threadId() ?? ""];

/** A side chat is about something, so there has to be a message first. */
export const possible = (): boolean => (conversation.open?.runs.length ?? 0) > 0;
export const sides = (): Thread[] => beside()?.list ?? [];
export const side = (): ThreadContent | undefined => chats[beside()?.open ?? ""];
export const sideRuns = () => side()?.runs ?? [];
export const sideText = (): string => side()?.draft.text ?? beside()?.loose ?? "";
export const answering = () => sideRuns().find((r) => isActive(r.state));

/* Loading -------------------------------------------------------------- */

let loading = 0;
let early: AgentEvent[] = [];

async function read(id: string): Promise<void> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return;
  loading += 1;
  try {
    const content = await call("thread_open", { workspaceId, threadId: id });
    // What is being typed is newer than what was saved.
    const typed = chats[id] && unwrap(chats[id]).draft;
    setChats(id, reconcile(typed ? { ...content, draft: structuredClone(typed) } : content));
  } finally {
    loading -= 1;
    const all = early;
    early = [];
    for (const e of all) apply(e);
  }
}

/** Finds the side chats of a conversation and shows the newest one. */
export async function lookBeside(id: string): Promise<void> {
  listen();
  const list = await call("side_list", { threadId: id });
  const open = besides[id]?.open ?? list[0]?.id ?? null;
  setBesides(id, { list, open, loose: besides[id]?.loose ?? "" });
  if (open) await read(open);
}

export async function showSide(id: string | null): Promise<void> {
  const main = threadId();
  if (!main) return;
  setProblem(null);
  if (id && !chats[id]) await read(id);
  setBesides(main, "open", id);
  setWanted((n) => n + 1);
}

function apply(e: AgentEvent): void {
  if (loading) early.push(e);
  setChats(
    e.threadId,
    produce((chat) => {
      const run = chat.runs.find((r) => r.id === e.runId);
      if (run) applyEvent(run, e);
    }),
  );
}

/** Text arrives in small pieces, and showing them together keeps a long reply cheap. */
const TOGETHER = 50;
let pending: AgentEvent[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
function showPending(): void {
  clearTimeout(timer);
  timer = undefined;
  const all = pending;
  pending = [];
  for (const e of all) apply(e);
}

let heard = false;
function listen(): void {
  if (heard) return;
  heard = true;
  void on("agent:event", (e) => {
    if (!chats[e.threadId]) return;
    pending.push(e);
    if (e.kind === "text") {
      timer ??= setTimeout(showPending, TOGETHER);
      return;
    }
    showPending();
    if (e.kind === "state" && !isActive(e.state)) void read(e.threadId).catch(() => {});
  });
}

/* Writing -------------------------------------------------------------- */

const making = new Map<string, Promise<string>>();
/** The side chat that is written in, made now if there is none. */
function ensure(main: string): Promise<string> {
  const known = besides[main]?.open;
  if (known) return Promise.resolve(known);
  const under = making.get(main);
  if (under) return under;
  const work = (async () => {
    const thread = await call("side_create", { threadId: main });
    await read(thread.id);
    setChats(thread.id, "draft", { ...emptyDraft(), text: besides[main]?.loose ?? "" });
    setBesides(main, (b) => ({
      list: [thread, ...b.list.filter((t) => t.id !== thread.id)],
      ...{ open: thread.id, loose: "" },
    }));
    return thread.id;
  })().finally(() => making.delete(main));
  making.set(main, work);
  return work;
}

const unsaved = new Set<string>();
let saving: ReturnType<typeof setTimeout> | undefined;
async function save(): Promise<void> {
  clearTimeout(saving);
  const all = [...unsaved];
  unsaved.clear();
  await Promise.all(
    all.map(async (main) => {
      const id = await ensure(main);
      const now = chats[id];
      if (now) await call("thread_save_draft", { threadId: id, draft: unwrap(now.draft) });
    }),
  ).catch(() => {});
}
onFlush(save);

export function writeSide(text: string): void {
  const main = threadId();
  if (!main) return;
  const open = besides[main]?.open;
  if (open) setChats(open, "draft", "text", text);
  else setBesides(main, (b) => ({ list: b?.list ?? [], open: null, loose: text }));
  unsaved.add(main);
  clearTimeout(saving);
  saving = setTimeout(() => void save(), 400);
}

/** Puts a passage in the box of the side chat, to ask about it. */
export function askAbout(passage: string): void {
  if (passage) writeSide(quote(sideText(), passage));
  setWanted((n) => n + 1);
}

/* Who answers ---------------------------------------------------------- */

export interface Answerer {
  provider: AgentProvider;
  model: string | null;
}
/** Whoever works beside it if they can only answer, too, or else who answers questions. */
export function answerer(): Answerer | null {
  const own = picked[threadId() ?? ""];
  const ask: Choice = { mode: "ask", provider: null, model: null, effort: null };
  const all: [AgentProvider | undefined, string | null][] = [
    [providers()?.find((p) => p.id === own?.provider), own?.model ?? null],
    [chosenProvider(), chosenModel()],
    [chosenProvider(ask), chosenModel(ask)],
    [providers()?.find((p) => canUse(p, "ask")), null],
  ];
  for (const [provider, model] of all) {
    if (provider && canUse(provider, "ask")) return { provider, model };
  }
  return null;
}
export const pickAnswerer = (provider: AgentProvider["id"], model: string | null): void => {
  const main = threadId();
  if (main) setPicked(main, { provider, model });
};

/** Who would now get a part of the conversation that only others have seen. */
export function stranger(): AgentProvider | null {
  const using = answerer()?.provider;
  if (!using || sideRuns().some((r) => r.provider === using.id)) return null;
  const main = conversation.open?.runs ?? [];
  const seen = new Set(
    main.filter((r) => r.provider === using.id).flatMap((r) => [r.id, ...r.earlier]),
  );
  return main.some((r) => !seen.has(r.id)) ? using : null;
}

/* Sending -------------------------------------------------------------- */

export async function sendSide(): Promise<void> {
  const main = conversation.open;
  const text = sideText().trim();
  if (!main || !text || answering() || sendingSide()) return;
  setSendingSide(true);
  setProblem(null);
  try {
    if (!providers()) await loadProviders();
    const using = answerer();
    if (!using) throw new AppError("unavailable", unready("ask"));
    const about = mainAsItIs(unwrap(main));
    const id = await ensure(main.thread.id);
    const next = nextTurn(unwrap(chats[id])?.runs ?? [], {
      ...emptyDraft(),
      ...{ text, attachments: [about] },
    });
    if (next.problem) throw new AppError("invalid", next.problem);
    await call("ask_start", {
      ...{ threadId: id, provider: using.provider.id, model: using.model, effort: null },
      ...{ text, prompt: next.prompt, context: structuredClone(unwrap(next.context)) },
      ...{ earlier: next.earlier.map((r) => r.id), target: null },
    });
    // Anything written meanwhile stays.
    const now = chats[id]?.draft.text ?? "";
    setChats(id, "draft", "text", now.trim() === text ? "" : now);
    unsaved.add(main.thread.id);
    await Promise.all([save(), read(id)]);
    const list = await call("side_list", { threadId: main.thread.id });
    setBesides(main.thread.id, "list", list);
  } catch (e) {
    setProblem(inWords(e));
  } finally {
    setSendingSide(false);
  }
}

export async function stopSide(): Promise<void> {
  const run = answering();
  if (run) await call("agent_cancel", { runId: run.id }).catch((e) => setProblem(inWords(e)));
}

export async function deleteSide(): Promise<void> {
  const main = threadId();
  const id = beside()?.open;
  if (!main || !id) return;
  setProblem(null);
  try {
    await call("thread_delete", { threadId: id });
    const list = besides[main]?.list.filter((t) => t.id !== id) ?? [];
    setBesides(main, { list, open: null });
    setChats(produce((all) => void delete all[id]));
    await showSide(list[0]?.id ?? null);
  } catch (e) {
    setProblem(inWords(e));
  }
}
