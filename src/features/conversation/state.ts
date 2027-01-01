import {
  batch,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  untrack,
  on as when,
} from "solid-js";
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import { saveSession, session, setSession, settings, workspace } from "../../lib/app-state";
import type {
  AgentEvent,
  AgentItem,
  AgentProvider,
  AgentRun,
  ApprovalAnswer,
  ContextAttachment,
  Layout,
  NoteTarget,
  PageCapture,
  Permission,
  RunMode,
  TalkState,
  Thread,
  ThreadContent,
  ThreadDraft,
  ThreadSummary,
} from "../../lib/contracts";
import { onFlush } from "../../lib/flush";
import { AppError, call, on } from "../../lib/ipc";
import { AI, accessFor, chosenSite, HELPER_LIMITS } from "../../lib/prefs/ai";
import { say } from "../../lib/windows";
import { writerOf, writtenFor } from "../handoff/written";
import { calledIn } from "../providers/names";
import { loadProviders, providers, providersError, setProviders } from "../providers/state";
import { withAttachment } from "./attachments";
import { isHard, type Pick as Picked, pairOf } from "./auto";
import { applyBuild, endBuild } from "./build-events";
import { withoutCover } from "./cover-line";
import { MAY_LOOK_UP } from "./lookup-words";
import { projectDefaults } from "./project-defaults";
import {
  buildPrompt,
  contextKey,
  copyKey,
  isActive,
  isSource,
  nextLabel,
  nextTurn,
  OFF,
} from "./turn";
import { isUnseen, loadUnseen } from "./unseen";

const DRAFT_DELAY = 400;
const RELOAD_DELAY = 30;
/** Text arrives in small pieces. Showing them together keeps a long reply cheap. */
const TEXT_DELAY = 50;
const MAX_HELD = 1_000;
const HOLD_MS = 15_000;
const MAX_REPORT = 8_000;

export const emptyDraft = (): ThreadDraft => ({
  text: "",
  attachments: [],
  mode: "ask",
  provider: null,
  model: null,
  effort: null,
  fast: null,
  helpers: settings()?.ai?.helpers ?? true,
  helpersAtOnce: null,
  permission: null,
  left: [],
  withReading: false,
});

const eachMode = <T>(make: (mode: Layout) => T): Record<Layout, T> => ({
  browse: make("browse"),
  research: make("research"),
  build: make("build"),
});

/**
 * The open conversation and the list it is in. Browse, Research and Build each have one of
 * their own, and going from one to another brings that one back.
 */
export const [conversation, setConversation] = createStore<{
  /** Whose conversation this is. New ones belong here. */
  mode: Layout;
  open: ThreadContent | null;
  /** Used until a first message or attachment makes a thread. */
  loose: Record<Layout, ThreadDraft>;
  list: ThreadSummary[];
  /** Replies meant for a note, from conversations that are no longer open. */
  aside: AgentRun[];
}>({ mode: session.layout, open: null, loose: eachMode(emptyDraft), list: [], aside: [] });

export { loadProviders, providers, providersError, setProviders };
export const [sending, setSending] = createSignal(false);

export interface NoticeAction {
  label: string;
  run: () => void;
}
interface Notice {
  text: string;
  /** Pasting the text by hand is a way out. */
  paste: boolean;
  /** Other ways on, best first. With pasting there are never more than two. */
  actions: NoticeAction[];
}
const [shownNotice, showNotice] = createSignal<Notice | null>(null);
/** Something the person should know about the message being written. */
export const notice = shownNotice;
export const setNotice = (text: string | null, paste = false, actions: NoticeAction[] = []) =>
  showNotice(text === null ? null : { text, paste, actions: actions.slice(0, paste ? 1 : 2) });
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Changes when a surface should put the keyboard in the message box, or on Send. */
export const [composerFocus, setComposerFocus] = createSignal<{ on: "box" | "send" } | null>(null);
export const focusComposer = () => setComposerFocus({ on: "box" });
/** For a message that only needs a look before it goes. Waits until it can be sent. */
export const focusSend = () => setComposerFocus({ on: "send" });
let focused: ReturnType<typeof composerFocus> = null;
/** Answers once for each request, so a composer that comes back does not take the keyboard. */
export function takeFocus(): "box" | "send" | null {
  const wanted = composerFocus();
  if (wanted === focused) return null;
  focused = wanted;
  return wanted?.on ?? null;
}

export const threadId = () => conversation.open?.thread.id ?? null;
export const runs = () => conversation.open?.runs ?? [];
const looseDraft = () => conversation.loose[conversation.mode];
export const draft = () => conversation.open?.draft ?? looseDraft();
export const activeRun = () => runs().find((r) => isActive(r.state));

const everyRun = () => [
  ...runs(),
  ...(conversation.open?.helpers ?? []).flatMap((h) => h.runs),
  ...conversation.aside,
];
/** Every run on screen, helpers' included, and replies that still wait in a note. */
export const runById = (id: string): AgentRun | undefined => everyRun().find((r) => r.id === id);

/** Changes when another conversation takes the place of this one. */
let place = 0;
export const currentPlace = () => place;

/** What helpers reported after their lead had already finished, and what researches wrote. */
const reports = (): ContextAttachment[] => [
  ...writtenFor(conversation.open?.thread.id),
  ...(conversation.open?.helpers ?? []).flatMap((h) => {
    const last = h.runs.at(-1);
    const said = withoutCover(
      last?.transcript.findLast((i) => i.kind === "text")?.text ?? "",
    ).trim();
    if (!last || !said || isActive(last.state) || last.reported) return [];
    const content = said.length > MAX_REPORT ? `${said.slice(0, MAX_REPORT)}\n[…]` : said;
    return [{ kind: "result" as const, id: last.id, title: h.thread.title, content }];
  }),
];

/** The run whose undecided changes the next build carries on from. */
export function undecidedRun(): AgentRun | undefined {
  return runs().findLast((r) => r.mode === "build" && r.review === "open");
}
export function continuedRun(): AgentRun | undefined {
  const open = undecidedRun();
  return open && !draft().left.includes(copyKey(open.id)) ? open : undefined;
}

export const turn = createRoot(() =>
  createMemo(() =>
    nextTurn(runs(), draft(), {
      continues: draft().mode === "build" ? (continuedRun()?.id ?? null) : null,
      reports: reports(),
      unseen: isUnseen,
      // Only a site's own choice: with pages off everywhere, one added by hand still counts.
      off: (url) => {
        const ai = settings()?.ai ?? AI;
        return chosenSite(ai, url) !== null && accessFor(ai, url) === "never";
      },
    }),
  ),
);

/* Loading -------------------------------------------------------------- */

let loads = 0;
/** Loads that have not finished. What they return may be older than what arrives meanwhile. */
let loading = 0;
/** The conversation being opened. Reloading another one must not stop it. */
let going: string | null = null;
let held: { event: AgentEvent; at: number }[] = [];

async function load(id: string): Promise<void> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return;
  loads += 1;
  const mine = loads;
  loading += 1;
  let content: ThreadContent;
  try {
    content = await call("thread_open", { workspaceId, threadId: id });
  } finally {
    loading -= 1;
  }
  if (mine !== loads || workspace()?.id !== workspaceId) return;
  showPending();
  // What is being typed is newer than what was saved.
  const typed = threadId() === id ? unwrap(draft()) : unsaved.get(id);
  if (typed) content.draft = structuredClone(typed);
  setConversation("open", reconcile(content, { key: "id" }));
  setConversation("aside", (all) => all.filter((r) => r.threadId !== id));
  const waiting = held;
  held = [];
  for (const h of waiting) take(h.event, h.at);
}

export async function refreshList(): Promise<void> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return;
  const list = await call("thread_list", { workspaceId });
  if (workspace()?.id === workspaceId) setConversation("list", reconcile(list, { key: "id" }));
}

const lastOf = (mode: Layout) => session.talks[mode].threadId;
function remember(id: string | null, mode = conversation.mode): void {
  if (lastOf(mode) === id) return;
  setSession("talks", mode, "threadId", id);
  saveSession();
}

/**
 * Whether a place comes back to this conversation. One that belongs to another place is
 * only a visitor here. One that nobody has filed yet is at home everywhere.
 */
const belongs = ({ origin }: Pick<Thread, "origin">, mode: Layout) =>
  origin === null || origin === mode;

/** The person filed this conversation, so only the place it belongs to now goes on with it. */
export function filed(thread: Thread): void {
  for (const mode of ["browse", "research", "build"] as const) {
    if (lastOf(mode) === thread.id && !belongs(thread, mode)) remember(null, mode);
  }
  if (threadId() !== thread.id) return;
  setConversation("open", "thread", thread);
  if (belongs(thread, conversation.mode)) remember(thread.id);
}

/** Keeps replies that a note still waits for, and saves the draft. Never stops the person. */
async function leave(): Promise<void> {
  const waiting = runs().filter((r) => r.target?.outcome === "open");
  if (waiting.length) {
    const kept = structuredClone(waiting.map((r) => unwrap(r)));
    setConversation("aside", (all) => [
      ...all.filter((r) => !kept.some((k) => k.id === r.id)),
      ...kept,
    ]);
  }
  setNotice(null);
  await flushDraft().catch(() =>
    setNotice("Your last draft could not be saved yet. Nagi keeps it while the window is open."),
  );
}

/**
 * Opens a conversation where the person is. It stays filed where it was. `keep` is for one
 * that this place comes back to although it is filed elsewhere, as a research does.
 */
export async function openThread(id: string, { keep = false } = {}): Promise<void> {
  here();
  if (threadId() !== id) {
    place += 1;
    const mine = place;
    await leave();
    // Another conversation, or another place, was chosen meanwhile.
    if (place !== mine) return;
  }
  going = id;
  try {
    await load(id);
  } finally {
    if (going === id) going = null;
  }
  const thread = threadId() === id && conversation.open?.thread;
  if (thread && !thread.parentThreadId && (keep || belongs(thread, conversation.mode))) {
    remember(id);
  }
}

/** An empty conversation. Nothing is saved until something is written. */
export async function newThread(): Promise<void> {
  const mode = here();
  place += 1;
  const mine = place;
  await leave();
  if (place !== mine) return;
  loads += 1;
  going = null;
  setConversation("open", null);
  setConversation("loose", mode, freshDraft(mode));
  remember(null);
}

/** Building is for a project, so only a new message in Build starts out as a change. */
const usualMode = (mode: Layout): RunMode =>
  mode === "build" && workspace()?.path ? "build" : "ask";

const AUTOMATIC = "nagi.browse-automatic";
/** Once: what Browse remembers from before it picked by itself was no choice against that. */
function startAutomatic(): void {
  try {
    if (localStorage.getItem(AUTOMATIC)) return;
    localStorage.setItem(AUTOMATIC, "1");
  } catch {
    return;
  }
  setSession("talks", "browse", { model: null, effort: null });
  saveSession();
}

/**
 * What a new conversation starts with: the choices from the settings or, where there
 * are none, the ones made last in the same place.
 */
const freshDraft = (mode: Layout): ThreadDraft => {
  if (mode === "browse") startAutomatic();
  const run = usualMode(mode);
  const { provider, model, effort, fast } = session.talks[mode];
  const last = usual(run).provider ? {} : { provider, model, effort, fast };
  return { ...emptyDraft(), ...last, mode: run };
};

let opening: Promise<void> | null = null;
/** Messages wait until the conversation they are meant for is here. */
function open(work: Promise<void>): Promise<void> {
  const mine = work.finally(() => {
    if (opening === mine) opening = null;
  });
  opening = mine;
  return mine;
}

/** The project whose conversations these are. */
let owner: string | undefined;
/** Runs when a project opens or closes. */
export function showWorkspace(): Promise<void> {
  loads += 1;
  place += 1;
  going = null;
  held = [];
  setNotice(null);
  owner = workspace()?.id;
  left.clear();
  setConversation({ mode: session.layout, open: null, list: [], aside: [] });
  setConversation("loose", eachMode(freshDraft));
  opening = null;
  if (!owner) return Promise.resolve();
  return open(Promise.all([refreshList(), restore()]).then(bringLoose));
}

/** Brings back the conversation that was open here last. */
async function restore(): Promise<void> {
  const { mode } = conversation;
  const id = lastOf(mode);
  if (!id) return;
  try {
    await load(id);
  } catch (e) {
    // It was temporary, or was deleted.
    if (!(e instanceof AppError && e.code === "not_found")) throw e;
    remember(null, mode);
    if (threadId() === id && conversation.mode === mode) setConversation("open", null);
    return;
  }
  const thread = conversation.open?.thread;
  if (thread?.id !== id || conversation.mode !== mode) return;
  // Research keeps what a project of its own is linked to, wherever that is filed.
  if (mode === "research" || belongs(thread, mode)) return;
  // It was filed somewhere else while another project was open.
  remember(null, mode);
  setConversation("open", null);
}

/** What the other places had open, so that going back shows it at once. */
const left = new Map<Layout, ThreadContent>();

/** Another window has had a place meanwhile, so what is known of it here is out of date. */
export const letGo = (mode: Layout): void => void left.delete(mode);

/** The message of a conversation as another window has it now, unless a newer one is here. */
export function draftElsewhere(id: string, now: ThreadDraft): void {
  if (unsaved.has(id)) return;
  if (threadId() === id) setConversation("open", "draft", reconcile(now));
  for (const [mode, content] of left) {
    if (content.thread.id === id) left.set(mode, { ...content, draft: now });
  }
}

/**
 * Goes to the conversation of another place. The one that was open is put down as it is
 * and nothing is written into the one that takes over.
 */
function enter(mode: Layout): void {
  place += 1;
  loads += 1;
  going = null;
  void leave();
  const from = conversation.open;
  if (from) left.set(conversation.mode, unwrap(from));
  else left.delete(conversation.mode);
  const id = lastOf(mode);
  const known = left.get(mode);
  batch(() => {
    setConversation({ mode, open: null });
    if (known && known.thread.id === id) {
      const typed = unsaved.get(id);
      setConversation("open", typed ? { ...known, draft: structuredClone(typed) } : known);
    }
  });
  open(restore().then(bringLoose)).catch(() =>
    setNotice("This conversation could not be loaded. Open it from the list to try again."),
  );
}

/** The place the person is in now, with its own conversation on screen. */
export const here = (): Layout =>
  untrack(() => {
    const { layout } = session;
    if (layout !== conversation.mode && owner && owner === workspace()?.id) enter(layout);
    return conversation.mode;
  });
createRoot(() => createEffect(when(() => session.layout, here)));

/** What was typed before the saved conversation had loaded belongs in it. */
function bringLoose(): void {
  const { mode } = conversation;
  const { text, attachments } = unwrap(looseDraft());
  if (!conversation.open || !(text || attachments.length)) return;
  const typed = structuredClone({ text, attachments });
  setConversation("loose", mode, freshDraft(mode));
  const now = draft();
  const more = typed.attachments.filter(
    (a) => !now.attachments.some((b) => contextKey(a) === contextKey(b)),
  );
  patchDraft({
    text: [now.text, typed.text].filter(Boolean).join("\n"),
    attachments: [...now.attachments, ...more],
  });
}

const creating = new Map<Layout, Promise<string>>();
/** The open conversation, made now if there is none. It belongs to the place it is made in. */
export function ensureThread(): Promise<string> {
  const mode = here();
  const known = threadId();
  if (known) return Promise.resolve(known);
  const under = creating.get(mode);
  if (under) return under;
  const work = (async () => {
    const workspaceId = workspace()?.id;
    if (!workspaceId) throw new AppError("invalid", "Open a project first.");
    const at = place;
    await opening?.catch(() => {});
    const restored = place === at && threadId();
    if (restored) return restored;
    const thread = await call("thread_create", { workspaceId, origin: mode });
    if (workspace()?.id !== workspaceId) throw new AppError("invalid", "The project was closed.");
    const made = structuredClone(unwrap(conversation.loose[mode]));
    const used = () => setConversation("loose", mode, freshDraft(mode));
    if (place !== at) {
      used();
      // Another conversation was opened meanwhile. This one keeps its draft in the list,
      // and its own place still comes back to it.
      if (conversation.mode !== mode && lastOf(mode) === null) remember(thread.id, mode);
      queueDraft(thread.id, made);
    } else {
      loads += 1;
      // At once, so that the message is never gone in between.
      batch(() => {
        used();
        setConversation("open", {
          ...{ thread, draft: made, runs: [], helpers: [], broughtFrom: null, copiedFrom: null },
        });
      });
      remember(thread.id);
      queueDraft();
    }
    void refreshList().catch(() => {});
    return thread.id;
  })().finally(() => {
    creating.delete(mode);
  });
  creating.set(mode, work);
  return work;
}

/* Drafts --------------------------------------------------------------- */

let timer: ReturnType<typeof setTimeout> | undefined;
/** Drafts that are newer than what is saved, by conversation. */
const unsaved = new Map<string, ThreadDraft>();
/** The last that was saved, for one that is not on screen any more. */
const written = new Map<string, ThreadDraft>();
let writing: Promise<unknown> = Promise.resolve();

function queueDraft(id = threadId(), value: ThreadDraft = draft()): void {
  if (!id) return;
  unsaved.set(id, structuredClone(unwrap(value)));
  clearTimeout(timer);
  timer = setTimeout(() => void flushDraft().catch(() => {}), DRAFT_DELAY);
}

export function flushDraft(): Promise<unknown> {
  clearTimeout(timer);
  const batch = [...unsaved];
  if (batch.length === 0) return writing;
  writing = writing
    .catch(() => {})
    .then(async () => {
      const failed: unknown[] = [];
      for (const [id, value] of batch) {
        try {
          await call("thread_save_draft", { threadId: id, draft: value });
          written.set(id, value);
          if (unsaved.get(id) === value) unsaved.delete(id);
          say({ kind: "draft", threadId: id, draft: value });
        } catch (e) {
          // A deleted conversation has nothing left to save.
          if (e instanceof AppError && e.code === "not_found") unsaved.delete(id);
          else failed.push(e);
        }
      }
      if (failed.length) throw failed[0];
    });
  return writing;
}
onFlush(async () => {
  // A first message may still be making its conversation.
  await Promise.allSettled(creating.values());
  await flushDraft();
});

/** Changes the unsent message. The first change makes the conversation. */
export function patchDraft(patch: Partial<ThreadDraft>): void {
  here();
  if (conversation.open) {
    setConversation("open", "draft", patch);
    queueDraft();
  } else {
    setConversation("loose", here(), patch);
    // A command such as "/new" is not a message, so it makes no conversation.
    const text = patch.text && !/^\/[a-z]*$/i.test(patch.text);
    if (text || patch.attachments?.length) void ensureThread().catch(() => {});
  }
}

export function addContext(item: ContextAttachment): boolean {
  const { attachments, problem } = withAttachment(draft().attachments, item);
  setNotice(problem ?? null);
  if (problem) return false;
  const key = contextKey(item);
  patchDraft({ attachments, left: draft().left.filter((k) => k !== key) });
  return true;
}

/** Takes things off the next message, whether they are new or from before. */
export function removeContext(...keys: string[]): void {
  const now = draft();
  const out = new Set(keys);
  // Older messages would otherwise move up into the room this makes.
  const sent = new Set(turn().earlier.map((r) => r.id));
  if (keys.some((k) => sent.has(k))) {
    for (const r of runs()) if (!isActive(r.state) && !sent.has(r.id)) out.add(r.id);
  }
  patchDraft({
    attachments: now.attachments.filter((a) => !out.has(contextKey(a))),
    left: [...new Set([...now.left, ...out])],
  });
}

/** What the person took off, as far as it exists in this conversation. */
export const leftOut = createRoot(() =>
  createMemo(() => {
    const known = new Set([
      ...runs().flatMap((r) => [r.id, ...r.context.map(contextKey)]),
      ...reports().map(contextKey),
    ]);
    return draft().left.filter((k) => known.has(k));
  }),
);
export function putBack(): void {
  const out = new Set(leftOut());
  patchDraft({ left: draft().left.filter((k) => !out.has(k)) });
}

/** Whether the next build carries on from the undecided changes or starts from the project. */
export function carryOn(yes: boolean): void {
  const open = undecidedRun();
  if (!open) return;
  const left = draft().left.filter((k) => k !== copyKey(open.id));
  patchDraft({ left: yes ? left : [...left, copyKey(open.id)] });
}

/** The highest label given in this conversation, also to sources that are just being sent. */
let labelled = { place: -1, highest: 0 };
export function nextSourceLabel(): number {
  const free = Number(nextLabel(runs(), draft()).slice(1));
  return Math.max(free, labelled.place === place ? labelled.highest + 1 : 1);
}
export function addCapture(capture: PageCapture): boolean {
  const highest = nextSourceLabel();
  const again = draft().attachments.filter(
    (a) => a.kind === "page" && capture.scope === "page" && a.source.url === capture.source.url,
  );
  // Reading a page a second time replaces the first reading.
  if (again.length)
    patchDraft({ attachments: draft().attachments.filter((a) => !again.includes(a)) });
  const added = addContext({
    kind: capture.scope,
    id: capture.id,
    title: capture.source.title.trim() || capture.source.url,
    label: `S${highest}`,
    source: capture.source,
    tabId: capture.tabId,
    blocks: capture.blocks,
    omitted: capture.omitted,
  });
  if (added) labelled = { place, highest };
  return added;
}

/* Sending -------------------------------------------------------------- */

/** Why this provider can't do this now, or null when it can. */
export function whyNot(p: AgentProvider, mode: RunMode): string | null {
  if (!p.available) return p.reason ?? `${calledIn(p, mode)} is not ready.`;
  if (mode === "ask") return p.readingReason;
  return permission() === "all" && !p.asksEdits
    ? `${p.name} can't ask before it changes a file, and this build is set to ask for everything.`
    : null;
}
export const canUse = (p: AgentProvider, mode: RunMode) => whyNot(p, mode) === null;

/** The build of this conversation that is at work now. */
const building = () => {
  const now = activeRun();
  return now?.mode === "build" ? now : undefined;
};
/** What a build here may do without asking: the one at work, or else the next one. */
export const permission = (): Permission =>
  building()?.permission ??
  draft().permission ??
  projectDefaults()?.defaultPermission ??
  settings()?.ai?.approvals ??
  AI.approvals;

/** For this conversation only. A build at work, and its helpers, follow at once. */
export async function setPermission(to: Permission): Promise<void> {
  const now = building();
  patchDraft({ permission: to });
  if (!now) return;
  try {
    await call("agent_permission", { runId: now.id, permission: to });
  } catch (e) {
    // It may have ended a moment ago, and then the next message has it.
    if (runById(now.id) && isActive(runById(now.id)?.state ?? "done")) setNotice(message(e));
  }
}

/** What the settings say questions and builds start with. */
export function usual(mode: RunMode) {
  const ai = settings()?.ai;
  const own = mode === "build" ? projectDefaults() : undefined;
  if (own?.defaultProvider) {
    const provider = own.defaultProvider as AgentProvider["id"];
    return { provider, model: own.defaultModel ?? null, effort: ai?.effort ?? null };
  }
  const [provider, model] =
    mode === "ask" ? [ai?.askProvider, ai?.askModel] : [ai?.buildProvider, ai?.buildModel];
  return { provider: provider ?? null, model: model ?? null, effort: ai?.effort ?? null };
}

/** Who answers a message. The home of Research has one that is in no conversation yet. */
export type Choice = Pick<ThreadDraft, "mode" | "provider" | "model" | "effort" | "fast">;

/** The chosen provider. Never another one in its place. */
export function chosenProvider(from: Choice = draft()): AgentProvider | undefined {
  const all = providers() ?? [];
  const { mode } = from;
  const wanted = from.provider ?? usual(mode).provider;
  if (wanted) return all.find((p) => p.id === wanted);
  return all.find((p) => canUse(p, mode));
}

/**
 * What Browse picks by itself for a question, or null where it does not: in the other places,
 * for a build, and once the person has chosen a model. One that was smart stays so.
 */
export function automatic(from: Choice = draft()): Picked | null {
  if (from.mode !== "ask" || conversation.mode !== "browse") return null;
  if (from.provider && from.model) return null;
  const using = chosenProvider(from);
  if (!using) return null;
  const { quick, smart } = pairOf(using);
  const before = runs().filter((r) => r.mode === "ask" && r.provider === using.id);
  const last = before.at(-1);
  if (last && last.model === smart.model && last.effort === smart.effort) return smart;
  const { context, prompt } = turn();
  const talk = { text: draft().text, asked: before.length, sources: context.length };
  return isHard({ ...talk, size: prompt.length }) ? smart : quick;
}

/** The model that answers. Null is the provider's own default. */
export function chosenModel(from: Choice = draft()): string | null {
  const auto = automatic(from);
  return auto ? auto.model : pickedModel(from);
}

/** The one that the person or the settings have picked, which is who does longer work. */
export function pickedModel(from: Choice = draft()): string | null {
  const using = chosenProvider(from);
  const { provider, model, mode } = from;
  if (provider) return model;
  const set = usual(mode);
  // A model belongs to one provider, so it only counts with the one it was chosen for.
  return set.provider && using?.models.some((m) => m.id === set.model) ? set.model : null;
}

/** How hard it can be told to think with this model. */
export const effortsOf = (p: AgentProvider | undefined, model: string | null): string[] =>
  (model ? p?.models.find((m) => m.id === model)?.efforts : p?.efforts) ?? [];

/** What a model is called, or null for the provider's own default. */
export const modelName = (provider: AgentProvider["id"], model: string | null): string | null =>
  model &&
  (providers()
    ?.find((p) => p.id === provider)
    ?.models.find((m) => m.id === model)?.name ??
    model);

/** A provider and its model, without saying "Grok, Grok 4.5". */
export function fullName(p: AgentProvider, model: string | null, mode: RunMode = "build"): string {
  const called = calledIn(p, mode);
  const name = modelName(p.id, model) ?? p.ownModel;
  if (!name) return called;
  return name.startsWith(called) ? name : `${called}, ${name}`;
}

/** Null is what the model does by itself. */
export function chosenEffort(from: Choice = draft()): string | null {
  const auto = automatic(from);
  if (!auto) return pickedEffort(from);
  const own = from.provider ? from.effort : null;
  return own && effortsOf(chosenProvider(from), auto.model).includes(own) ? own : auto.effort;
}
export function pickedEffort(from: Choice = draft()): string | null {
  const { provider, effort, mode } = from;
  const wanted = provider ? effort : usual(mode).effort;
  const known = effortsOf(chosenProvider(from), pickedModel(from));
  return wanted && known.includes(wanted) ? wanted : null;
}

/** What a model says about being faster, or null when it can't be. */
export const fastOf = (p: AgentProvider | undefined, model: string | null) =>
  p?.models.find((m) => m.id === model)?.fast ?? null;

/** Whether it answers the faster way. Null when there is no such choice. */
export function chosenFast(from: Choice = draft()): boolean | null {
  const can = fastOf(chosenProvider(from), chosenModel(from));
  // A question has no tools and no speed of its own.
  return can && from.mode === "build" ? (from.fast ?? can.usual) : null;
}

export type ChoicePatch = Partial<Omit<Choice, "mode">>;
/** One choice along with the ones it depends on. */
export const withChoice = (from: Choice, patch: ChoicePatch): Omit<Choice, "mode"> => ({
  provider: chosenProvider(from)?.id ?? null,
  ...lasting(from),
  fast: from.fast ?? null,
  ...patch,
});
/** What the next message starts with: a choice, and never what was only picked for this one. */
const lasting = (from: Choice) =>
  automatic(from)
    ? { model: null, effort: from.provider ? from.effort : null }
    : { model: pickedModel(from), effort: pickedEffort(from) };

/** Puts one choice in the draft along with the ones it depends on. */
export function choose(patch: ChoicePatch): void {
  const chosen = withChoice(draft(), patch);
  patchDraft(chosen);
  prefer(chosen);
}

/** The next new conversation in this place starts with the same choices. */
function prefer(
  chosen: Pick<TalkState, "provider" | "model" | "effort" | "fast">,
  mode = conversation.mode,
): void {
  setSession("talks", mode, chosen);
  saveSession();
}

/** How many helpers may work at once in the settings, which a message can only lower. */
export const mostHelpers = () => settings()?.ai?.helpersAtOnce || Number.POSITIVE_INFINITY;
export const helpersAtOnce = () => Math.min(draft().helpersAtOnce ?? mostHelpers(), mostHelpers());
/** What a message can be given, the most there can be last. */
export const helperLimits = (): number[] => [
  ...HELPER_LIMITS.filter((n) => n < mostHelpers()),
  mostHelpers(),
];
/** The most is what the settings say, so choosing it follows them. */
export const limitHelpers = (n: number) =>
  patchDraft({ helpers: true, helpersAtOnce: n === mostHelpers() ? null : n });

/** Why nothing can answer, in the providers' own words. */
export const unready = (mode: RunMode) =>
  ["No provider is ready."]
    .concat((providers() ?? []).flatMap((p) => whyNot(p, mode) ?? []))
    .join(" ");

const [agreed, setAgreed] = createSignal<ReadonlySet<string>>(new Set());
const agreement = (provider: string, key: string) => `${threadId()}|${provider}|${key}`;

/** Who wrote a report, and so knows it. */
const writtenBy = (item: ContextAttachment) =>
  writerOf(conversation.open?.thread.id, item.id) ?? runById(item.id)?.provider;

/** Someone who would now get a part of this conversation that only others have seen. */
export function newRecipient(): { provider: AgentProvider; keys: string[] } | undefined {
  const using = chosenProvider();
  if (!using) return undefined;
  const { earlier, carried, reports: reported } = turn();
  const theirs = runs().filter((r) => r.provider === using.id);
  const known = new Set(theirs.flatMap((r) => [r.id, ...r.earlier, ...r.context.map(contextKey)]));
  const keys = [
    ...earlier.map((r) => r.id),
    ...carried.map(contextKey),
    ...reported.filter((r) => writtenBy(r) !== using.id).map(contextKey),
  ].filter((key) => !known.has(key) && !agreed().has(agreement(using.id, key)));
  return keys.length ? { provider: using, keys } : undefined;
}

/** The person agreed that this provider gets these parts of this conversation. */
export function share(provider: string, keys: string[]): void {
  setAgreed((now) => new Set([...now, ...keys.map((key) => agreement(provider, key))]));
}

/** Takes off what was sent. Anything written or added since stays. */
function clearSent(
  id: string,
  sent: ThreadDraft,
  used: Pick<ThreadDraft, "provider" | "model" | "effort" | "fast">,
): void {
  const shown = threadId() === id ? conversation.open : null;
  const now = shown ? unwrap(draft()) : (unsaved.get(id) ?? sent);
  const origin = shown?.thread.origin ?? conversation.list.find((t) => t.id === id)?.origin;
  const keys = new Set(sent.attachments.map(contextKey));
  const next: ThreadDraft = {
    ...now,
    text: now.text.startsWith(sent.text) ? now.text.slice(sent.text.length).trimStart() : now.text,
    attachments: now.attachments.filter((a) => !keys.has(contextKey(a))),
    withReading: false,
    left: now.left.filter((key) => !key.startsWith(OFF)),
    // From here on this conversation belongs with one provider until the person changes it.
    ...(now.provider ? {} : used),
    // Building was chosen for that one message. Only Build's own conversations go on with it.
    ...(origin !== "build" ? { mode: "ask" as const } : {}),
  };
  if (shown) setConversation("open", "draft", next);
  queueDraft(id, next);
}

/**
 * Takes the message out of the box, because it goes somewhere else. The conversation it was
 * written in stays, so that what became of it can be shown there.
 */
export async function takeMessage(): Promise<{ threadId: string; draft: ThreadDraft }> {
  const sent = structuredClone(unwrap(draft()));
  const id = await ensureThread();
  const { provider, model, effort, fast } = sent;
  clearSent(id, sent, { provider, model, effort, fast });
  return { threadId: id, draft: sent };
}
/** Puts it back when nothing came of it. What was typed since comes after it. */
export function returnMessage(id: string, sent: ThreadDraft): void {
  const shown = threadId() === id;
  const now = shown ? unwrap(draft()) : (unsaved.get(id) ?? written.get(id));
  if (!now) {
    queueDraft(id, sent);
    return;
  }
  const back = {
    text: [sent.text, now.text].filter((t) => t.trim()).join("\n"),
    attachments: [...sent.attachments, ...now.attachments],
    // It was to be built, by whoever was picked for it.
    ...(sent.mode === "build" && !now.text.trim()
      ? {
          ...{ mode: sent.mode, provider: sent.provider, model: sent.model },
          ...{ effort: sent.effort, fast: sent.fast },
        }
      : {}),
  };
  if (shown) patchDraft(back);
  else queueDraft(id, { ...now, ...back });
}

/** Shows a run that was just started. It runs whether or not this works. */
async function showStarted(id: string): Promise<void> {
  try {
    await Promise.all([threadId() === id ? load(id) : null, refreshList()]);
  } catch (e) {
    if (!(e instanceof AppError)) console.error(e);
    setNotice("Your message was sent, but the conversation could not be shown again. Reopen it.");
  }
}

/** The same for a message that was sent without the person, who may be elsewhere by now. */
export const showIfOpen = showStarted;

/**
 * `after` is for the assistant alone. It is in the exact text, but not in the message shown.
 * Returns the run it started, which may be over before it is on screen.
 */
export async function send(after = ""): Promise<string | null> {
  if (activeRun() || sending()) return null;
  setSending(true);
  here();
  const mine = place;
  try {
    await deciding;
    // Another conversation has its own message.
    return place === mine ? await sendNow(after) : null;
  } finally {
    setSending(false);
  }
}

/** It may ask for something from the web in place of an answer. */
const follow = (place: { workspaceId: string; threadId: string }, runId: string) =>
  void import("./lookup").then((l) => l.followLookup(place, runId)).catch(console.error);

async function sendNow(extra: string): Promise<string | null> {
  await loadUnseen();
  const searches = draft().mode === "ask" && settings()?.ai?.lookUp !== false;
  const after = searches ? extra + MAY_LOOK_UP : extra;
  const { mode } = conversation;
  const using = chosenProvider();
  const next = turn();
  const sent = structuredClone(unwrap(draft()));
  const hasContent =
    Boolean(sent.text.trim()) ||
    (sent.mode === "build" &&
      sent.attachments.some((a) => a.kind === "image" || a.kind === "upload"));
  if (!using || !canUse(using, sent.mode) || !hasContent || next.problem) {
    return null;
  }
  if (activeRun() || newRecipient()) return null;
  const used = {
    ...{ provider: using.id, model: chosenModel(), effort: chosenEffort() },
    fast: chosenFast(),
  };
  const common = {
    ...used,
    text: sent.text.trim(),
    // The words of the person come first in it.
    prompt: after ? sent.text + after + next.prompt.slice(sent.text.length) : next.prompt,
    context: structuredClone(unwrap(next.context)),
    earlier: next.earlier.map((r) => r.id),
  };
  const kept = { ...used, ...lasting(draft()) };
  const continueRunId = continuedRun()?.id ?? null;
  const helpers = sent.helpers && using.helpersReason === null;
  setNotice(null);
  let run: string | null = null;
  try {
    const id = await ensureThread();
    if (sent.mode === "ask") {
      run = await call("ask_start", { threadId: id, ...common, target: null });
      const workspaceId = conversation.open?.thread.workspaceId ?? workspace()?.id;
      if (searches && workspaceId) follow({ workspaceId, threadId: id }, run);
    } else {
      const atOnce = helpers ? sent.helpersAtOnce : null;
      run = await call("agent_start", {
        ...{ threadId: id, ...common, continueRunId },
        current: buildPrompt(sent.text + after, next.context),
        ...{ helpers, helpersAtOnce: atOnce, permission: sent.permission },
      });
    }
    clearSent(id, sent, kept);
    prefer(kept, mode);
    await showStarted(id);
  } catch (e) {
    // What was typed stays in the box, so nothing needs to be written again.
    setNotice(message(e));
  }
  return run;
}

/**
 * Asks about part of a note straight away, in the open conversation, and
 * leaves the message being written alone. Only what is passed here is sent,
 * nothing from earlier. Returns the run that will hold the reply.
 */
export async function askNow(request: {
  text: string;
  attachments: ContextAttachment[];
  target: NoteTarget;
}): Promise<string> {
  here();
  if (!providers()) await loadProviders();
  const from: Choice = { ...unwrap(draft()), mode: "ask" };
  const using = chosenProvider(from);
  if (!using) throw new AppError("unavailable", unready("ask"));
  const problem = whyNot(using, "ask");
  if (problem) throw new AppError("unavailable", problem);
  if (activeRun()) throw new AppError("invalid", "Wait for the current reply, or stop it first.");
  const { text, attachments, target } = request;
  const next = nextTurn([], { ...emptyDraft(), text, attachments });
  if (next.problem) throw new AppError("invalid", next.problem);
  const [model, effort] = [chosenModel(from), chosenEffort(from)];
  const id = await ensureThread();
  const run = await call("ask_start", {
    threadId: id,
    provider: using.id,
    model,
    effort,
    text,
    prompt: next.prompt,
    context: structuredClone(unwrap(next.context)),
    earlier: [],
    target,
  });
  await showStarted(id);
  return run;
}

const patchRun = (id: string, change: (r: AgentRun) => void) =>
  setConversation(
    produce((all) => {
      const lists = [
        all.open?.runs ?? [],
        all.aside,
        ...(all.open?.helpers ?? []).map((h) => h.runs),
      ];
      const run = lists.flat().find((r) => r.id === id);
      if (run) change(run);
    }),
  );

export async function setOutcome(runId: string, outcome: NoteTarget["outcome"]): Promise<void> {
  await call("run_set_outcome", { runId, outcome });
  patchRun(runId, (r) => {
    if (r.target) r.target.outcome = outcome;
  });
}

/** Shows an answer at once, before the core confirms it. */
export const setAnswer = (
  runId: string,
  requestId: string,
  answer: ApprovalAnswer,
  said: string | null = null,
) =>
  patchRun(runId, (r) => {
    const asked = r.approvals.find((q) => q.requestId === requestId);
    if (asked) Object.assign(asked, { answer, said });
  });

/** Answers a waiting multi-choice question from an agent. */
export async function answerChoices(
  runId: string,
  requestId: string,
  answers: Record<string, string[]>,
): Promise<void> {
  await call("run_choose", { runId, requestId, answers });
  patchRun(runId, (r) => {
    if (r.build?.choices?.requestId === requestId) r.build.choices = null;
  });
}

/**
 * Rewinds the conversation to before `runId`, returning its text and attachments to the
 * composer. When `files` is true, asks the core to restore the folder's checkpoint as well.
 */
export async function rewindThread(runId: string, files: boolean): Promise<boolean> {
  const restored = await call("thread_rewind", { runId, files });
  setConversation(
    produce((all) => {
      if (!all.open) return;
      const at = all.open.runs.findIndex((r) => r.id === runId);
      if (at >= 0) all.open.runs.splice(at);
      all.open.helpers = all.open.helpers.filter((h) =>
        all.open?.runs.some((r) => r.id === h.thread.parentRunId),
      );
    }),
  );
  patchDraft({ text: restored.text, attachments: restored.context });
  focusComposer();
  void refreshList().catch(() => {});
  return true;
}

/** Creates a new conversation with everything up to and including `runId`, and opens it. */
export async function forkThread(runId: string): Promise<Thread> {
  const forked = await call("thread_fork", { runId });
  await refreshList().catch(() => {});
  await openThread(forked.id);
  return forked;
}

let deciding: Promise<unknown> = Promise.resolve();
/**
 * Adds the named files of a run to the project, or discards everything it did.
 * What is sent next waits for this, so it starts from what was decided.
 */
export function decide(runId: string, add: string[] | null): Promise<void> {
  const work = (
    add ? call("agent_accept", { runId, paths: add }) : call("agent_reject", { runId })
  ).then(() =>
    patchRun(runId, (r) => {
      r.review = add ? "accepted" : "rejected";
      r.acceptedPaths = add ?? [];
    }),
  );
  deciding = Promise.allSettled([deciding, work]);
  return work;
}

/** What waits for the person to arrive in Build. */
let prepared: { items: ContextAttachment[]; fresh: boolean } | null = null;
/**
 * Puts something into an unsent build request. Nothing runs. Build's own conversation takes
 * it at once. Anywhere else it waits for `startTask`, so the conversation there stays as it is.
 */
export function prepareBuild(items: ContextAttachment[], { fresh = false } = {}): void {
  const ownBuild =
    here() === "build" && (!threadId() || conversation.open?.thread.origin === "build");
  if (ownBuild && !fresh) intoRequest(items);
  else prepared = { items, fresh: fresh || !ownBuild };
}
/** Takes out what was prepared, for whoever has to ask for a project first. */
export function takePrepared(): ContextAttachment[] {
  const { items } = prepared ?? { items: [] };
  prepared = null;
  return items;
}

/**
 * Makes a Build conversation of what was prepared. A request that is still being put together,
 * with nothing written yet, takes it as well. Without anything prepared this does nothing.
 */
export async function startTask(): Promise<void> {
  const task = prepared;
  prepared = null;
  if (!task) return;
  here();
  await opening?.catch(() => {});
  const { text, attachments } = draft();
  const own = conversation.open?.thread.origin === "build";
  const gathering = own && !runs().length && !text && attachments.length > 0;
  if (threadId() && (task.fresh || !gathering)) await newThread();
  intoRequest(task.items);
}

function intoRequest(items: ContextAttachment[]): void {
  const kept = draft().attachments.filter((a) => !isSource(a));
  const reading = draft().attachments.length - kept.length;
  patchDraft({ mode: "build", withReading: false, attachments: kept });
  items.forEach(addContext);
  if (reading) {
    setNotice(
      "The page you had added is not part of this request. Add it again if the work needs it.",
    );
  }
  focusComposer();
}

/* Events --------------------------------------------------------------- */

function append(items: AgentItem[], item: AgentItem): void {
  const last = items.at(-1);
  if (item.kind === "text" && last?.kind === "text") last.text += item.text;
  else items.push(item);
}

export function applyEvent(run: AgentRun, e: AgentEvent): void {
  // The run was loaded with this already in it.
  if (e.seq <= run.seq) return;
  run.seq = e.seq;
  switch (e.kind) {
    case "item": {
      const item = e.item;
      const at = run.transcript.findIndex((p) =>
        item.kind === "step"
          ? p.kind === "step" && p.id === item.id
          : item.kind === "tasks" && p.kind === "tasks",
      );
      if (at < 0) run.transcript.push(item);
      else run.transcript[at] = item;
      break;
    }
    case "choices":
      if (run.build) run.build.choices = e.asked;
      break;
    case "chosen":
      if (run.build?.choices?.requestId === e.requestId) run.build.choices = null;
      break;
    case "tokens":
      if (run.build) run.build.tokens = e.tokens;
      break;
    case "text":
      append(run.transcript, { kind: "text", text: e.text });
      break;
    case "tool":
      append(run.transcript, { kind: "tool", name: e.name, detail: e.detail });
      break;
    case "approval":
      if (!run.approvals.some((q) => q.requestId === e.requestId)) {
        run.approvals.push({
          requestId: e.requestId,
          name: e.name,
          detail: e.detail,
          answer: null,
          askedAt: e.at,
          said: null,
        });
      }
      break;
    case "answered": {
      const asked = run.approvals.find((q) => q.requestId === e.requestId);
      if (asked) Object.assign(asked, { answer: e.answer, said: e.said ?? asked.said });
      break;
    }
    case "permission":
      run.permission = e.permission;
      break;
    case "state":
      run.state = e.state;
      run.message = e.message;
      if (e.review) run.review = e.review;
      if (e.state === "running") run.startedAt ??= e.at;
      if (!isActive(e.state)) {
        run.endedAt = e.at;
        for (const q of run.approvals) q.answer ??= "expired";
        endBuild(run, e.at);
      }
      break;
    default:
      applyBuild(run, e);
  }
}

function take(e: AgentEvent, at: number): void {
  const known = runById(e.runId) !== undefined;
  // A load that is under way may bring back an older state, and a new helper
  // speaks before its conversation has been loaded. Both are played again.
  if (loading > 0 || !known) {
    held = [
      ...held.filter((h) => Date.now() - h.at < HOLD_MS).slice(1 - MAX_HELD),
      { event: e, at },
    ];
  }
  if (known) patchRun(e.runId, (r) => applyEvent(r, e));
}

export function receive(e: AgentEvent): void {
  if (e.kind === "state") {
    setConversation("list", (t) => t.id === e.threadId, "state", e.state);
  }
  take(e, Date.now());
}

let pending: AgentEvent[] = [];
let pendingTimer: ReturnType<typeof setTimeout> | undefined;
/** Applies the text that was waiting to be shown together. */
function showPending(): void {
  clearTimeout(pendingTimer);
  pendingTimer = undefined;
  const all = pending;
  pending = [];
  for (const e of all) receive(e);
}
function receiveSoon(e: AgentEvent): void {
  pending.push(e);
  if (e.kind !== "text") showPending();
  else pendingTimer ??= setTimeout(showPending, TEXT_DELAY);
}

export async function attachConversationEvents(): Promise<() => void> {
  let reloading: ReturnType<typeof setTimeout> | undefined;
  let wanted = false;
  /** Several things change at once when a run ends, so they share one reload. */
  const reload = (id: string) => {
    const open = conversation.open;
    const ours = open?.thread.id === id || open?.helpers.some((h) => h.thread.id === id);
    if (ours) wanted = true;
    reloading ??= setTimeout(() => {
      reloading = undefined;
      const now = threadId();
      if (wanted && now && (going === null || going === now)) void load(now).catch(() => {});
      wanted = false;
      void refreshList().catch(() => {});
    }, RELOAD_DELAY);
  };
  const stops = await Promise.all([
    on("agent:event", (e) => {
      receiveSoon(e);
      // The saved run knows whether there is anything to review.
      if (e.kind === "state" && !isActive(e.state)) reload(e.threadId);
    }),
    on("thread:changed", (e) => {
      if (e.workspaceId === workspace()?.id) reload(e.threadId);
    }),
  ]);
  return () => {
    clearTimeout(reloading);
    clearTimeout(pendingTimer);
    for (const stop of stops) stop();
  };
}
