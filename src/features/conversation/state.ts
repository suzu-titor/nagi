import { createMemo, createRoot, createSignal } from "solid-js";
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import { saveSession, session, setSession, settings, workspace } from "../../lib/app-state";
import type {
  AgentEvent,
  AgentItem,
  AgentProvider,
  AgentRun,
  ApprovalAnswer,
  ContextAttachment,
  NoteTarget,
  PageCapture,
  RunMode,
  ThreadContent,
  ThreadDraft,
  ThreadSummary,
} from "../../lib/contracts";
import { onFlush } from "../../lib/flush";
import { AppError, call, on } from "../../lib/ipc";
import { AI, accessFor, chosenSite } from "../../lib/prefs/ai";
import { withAttachment } from "./attachments";
import { contextKey, copyKey, isActive, isSource, nextLabel, nextTurn, OFF } from "./turn";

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
  helpers: settings()?.ai?.helpers ?? true,
  helpersAtOnce: null,
  left: [],
  withReading: false,
});

/** The open conversation, shared by every surface, and the list it is in. */
export const [conversation, setConversation] = createStore<{
  open: ThreadContent | null;
  /** Used until a first message or attachment makes a thread. */
  loose: ThreadDraft;
  list: ThreadSummary[];
  /** Replies meant for a note, from conversations that are no longer open. */
  aside: AgentRun[];
}>({ open: null, loose: emptyDraft(), list: [], aside: [] });

export const [providers, setProviders] = createSignal<AgentProvider[] | null>(null);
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
export const draft = () => conversation.open?.draft ?? conversation.loose;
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

/** What helpers reported after their lead had already finished. */
const reports = (): ContextAttachment[] =>
  (conversation.open?.helpers ?? []).flatMap((h) => {
    const last = h.runs.at(-1);
    const said = last?.transcript.findLast((i) => i.kind === "text")?.text.trim();
    if (!last || !said || isActive(last.state) || last.reported) return [];
    const content = said.length > MAX_REPORT ? `${said.slice(0, MAX_REPORT)}\n[…]` : said;
    return [{ kind: "result" as const, id: last.id, title: h.thread.title, content }];
  });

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

function remember(id: string | null): void {
  setSession("threadId", id);
  saveSession();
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

/** Opens a conversation on every surface. */
export async function openThread(id: string): Promise<void> {
  if (threadId() !== id) {
    place += 1;
    await leave();
  }
  going = id;
  try {
    await load(id);
  } finally {
    if (going === id) going = null;
  }
  if (threadId() === id && !conversation.open?.thread.parentThreadId) remember(id);
}

/** An empty conversation. Nothing is saved until something is written. */
export async function newThread(): Promise<void> {
  place += 1;
  await leave();
  loads += 1;
  going = null;
  setConversation({ open: null, loose: { ...emptyDraft(), ...choices(), mode: usualMode() } });
  remember(null);
}

/**
 * What a new conversation starts with: the choices from the settings or, where
 * there are none, the ones made last. Its content does not carry over.
 */
const choices = (): Partial<ThreadDraft> => {
  if (usual(usualMode()).provider) return {};
  const { provider, model, effort } = draft();
  return { provider, model, effort };
};

/** Build is for changing a project, so a message there starts out as a change. */
const usualMode = (): RunMode =>
  session.layout === "build" && workspace()?.path ? "build" : "ask";

/** Fits an untouched conversation to the layout it is shown in. */
export function suitMode(): void {
  const { text, attachments, mode } = draft();
  if (runs().length || text || attachments.length || mode === usualMode()) return;
  patchDraft({ mode: usualMode() });
}

let opening: Promise<void> | null = null;
/** Runs when a project opens or closes. */
export function showWorkspace(): Promise<void> {
  loads += 1;
  place += 1;
  going = null;
  held = [];
  setNotice(null);
  const loose = { ...emptyDraft(), mode: usualMode() };
  setConversation({ open: null, loose, list: [], aside: [] });
  opening = null;
  if (!workspace()) return Promise.resolve();
  const work = restore().finally(() => {
    if (opening === work) opening = null;
  });
  opening = work;
  return work;
}

async function restore(): Promise<void> {
  const id = session.threadId;
  const last = async () => {
    if (!id) return;
    try {
      await load(id);
    } catch (e) {
      // It was temporary, or was deleted.
      if (!(e instanceof AppError && e.code === "not_found")) throw e;
      remember(null);
    }
  };
  await Promise.all([refreshList(), last()]);
  bringLoose();
}

/** What was typed before the saved conversation had loaded belongs in it. */
function bringLoose(): void {
  const { text, attachments } = unwrap(conversation.loose);
  if (!conversation.open || !(text || attachments.length)) return;
  const typed = structuredClone({ text, attachments });
  setConversation("loose", emptyDraft());
  const now = draft();
  const more = typed.attachments.filter(
    (a) => !now.attachments.some((b) => contextKey(a) === contextKey(b)),
  );
  patchDraft({
    text: [now.text, typed.text].filter(Boolean).join("\n"),
    attachments: [...now.attachments, ...more],
  });
}

let creating: Promise<string> | null = null;
/** The open conversation, made now if there is none. */
export function ensureThread(): Promise<string> {
  const open = threadId();
  if (open) return Promise.resolve(open);
  creating ??= (async () => {
    const workspaceId = workspace()?.id;
    if (!workspaceId) throw new AppError("invalid", "Open a project first.");
    await opening?.catch(() => {});
    const restored = threadId();
    if (restored) return restored;
    const here = place;
    const thread = await call("thread_create", { workspaceId });
    if (workspace()?.id !== workspaceId) throw new AppError("invalid", "The project was closed.");
    const made = structuredClone(unwrap(conversation.loose));
    if (place !== here) {
      // Another conversation was opened meanwhile. This one keeps its draft in the list.
      setConversation("loose", emptyDraft());
      queueDraft(thread.id, made);
    } else {
      loads += 1;
      setConversation({
        open: { thread, draft: made, runs: [], helpers: [] },
        loose: emptyDraft(),
      });
      remember(thread.id);
      queueDraft();
    }
    void refreshList().catch(() => {});
    return thread.id;
  })().finally(() => {
    creating = null;
  });
  return creating;
}

/* Drafts --------------------------------------------------------------- */

let timer: ReturnType<typeof setTimeout> | undefined;
/** Drafts that are newer than what is saved, by conversation. */
const unsaved = new Map<string, ThreadDraft>();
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
          if (unsaved.get(id) === value) unsaved.delete(id);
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
onFlush(flushDraft);

/** Changes the unsent message. The first change makes the conversation. */
export function patchDraft(patch: Partial<ThreadDraft>): void {
  if (conversation.open) {
    setConversation("open", "draft", patch);
    queueDraft();
  } else {
    setConversation("loose", patch);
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
  if (!p.available) return p.reason ?? `${p.name} is not ready.`;
  if (mode === "ask") return p.readingReason;
  return settings()?.ai?.approvals === "all" && !p.asksEdits
    ? `${p.name} can't ask before it changes a file. Settings say that every change waits for you.`
    : null;
}
export const canUse = (p: AgentProvider, mode: RunMode) => whyNot(p, mode) === null;

/** What the settings say questions and builds start with. */
function usual(mode: RunMode) {
  const ai = settings()?.ai;
  const [provider, model] =
    mode === "ask" ? [ai?.askProvider, ai?.askModel] : [ai?.buildProvider, ai?.buildModel];
  return { provider: provider ?? null, model: model ?? null, effort: ai?.effort ?? null };
}

/** Who answers a message. The home of Research has one that is in no conversation yet. */
export type Choice = Pick<ThreadDraft, "mode" | "provider" | "model" | "effort">;

/** The chosen provider. Never another one in its place. */
export function chosenProvider(from: Choice = draft()): AgentProvider | undefined {
  const all = providers() ?? [];
  const { mode } = from;
  const wanted = from.provider ?? usual(mode).provider;
  if (wanted) return all.find((p) => p.id === wanted);
  return all.find((p) => canUse(p, mode));
}

/** The model that answers. Null is the provider's own default. */
export function chosenModel(from: Choice = draft()): string | null {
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
export function fullName(p: AgentProvider, model: string | null): string {
  const name = modelName(p.id, model);
  if (!name) return p.name;
  return name.startsWith(p.name) ? name : `${p.name}, ${name}`;
}

/** Null is what the model does by itself. */
export function chosenEffort(from: Choice = draft()): string | null {
  const { provider, effort, mode } = from;
  const wanted = provider ? effort : usual(mode).effort;
  const known = effortsOf(chosenProvider(from), chosenModel(from));
  return wanted && known.includes(wanted) ? wanted : null;
}

export type ChoicePatch = Partial<Omit<Choice, "mode">>;
/** One choice along with the ones it depends on. */
export const withChoice = (from: Choice, patch: ChoicePatch): Omit<Choice, "mode"> => ({
  provider: chosenProvider(from)?.id ?? null,
  model: chosenModel(from),
  effort: chosenEffort(from),
  ...patch,
});
export const choose = (patch: ChoicePatch): void => patchDraft(withChoice(draft(), patch));

/** How many helpers may work at once in the settings, which a message can only lower. */
export const mostHelpers = () => settings()?.ai?.helpersAtOnce ?? 2;
export const helpersAtOnce = () => Math.min(draft().helpersAtOnce ?? mostHelpers(), mostHelpers());

/** Why nothing can answer, in the providers' own words. */
export const unready = (mode: RunMode) =>
  ["No provider is ready."]
    .concat((providers() ?? []).flatMap((p) => whyNot(p, mode) ?? []))
    .join(" ");

const [agreed, setAgreed] = createSignal<ReadonlySet<string>>(new Set());
const agreement = (provider: string, key: string) => `${threadId()}|${provider}|${key}`;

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
    ...reported.filter((r) => runById(r.id)?.provider !== using.id).map(contextKey),
  ].filter((key) => !known.has(key) && !agreed().has(agreement(using.id, key)));
  return keys.length ? { provider: using, keys } : undefined;
}

/** The person agreed that this provider gets these parts of this conversation. */
export function share(provider: string, keys: string[]): void {
  setAgreed((now) => new Set([...now, ...keys.map((key) => agreement(provider, key))]));
}

export async function loadProviders(): Promise<void> {
  setProviders(await call("agent_providers"));
}

/** Takes off what was sent. Anything written or added since stays. */
function clearSent(
  id: string,
  sent: ThreadDraft,
  used: Pick<ThreadDraft, "provider" | "model" | "effort">,
): void {
  const here = threadId() === id;
  const now = here ? unwrap(draft()) : (unsaved.get(id) ?? sent);
  const keys = new Set(sent.attachments.map(contextKey));
  const next: ThreadDraft = {
    ...now,
    text: now.text.startsWith(sent.text) ? now.text.slice(sent.text.length).trimStart() : now.text,
    attachments: now.attachments.filter((a) => !keys.has(contextKey(a))),
    withReading: false,
    left: now.left.filter((key) => !key.startsWith(OFF)),
    // From here on this conversation belongs with one provider until the person changes it.
    ...(now.provider ? {} : used),
  };
  if (here) setConversation("open", "draft", next);
  queueDraft(id, next);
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

export async function send(): Promise<void> {
  if (activeRun() || sending()) return;
  setSending(true);
  const here = place;
  try {
    await deciding;
    // Another conversation has its own message.
    if (place === here) await sendNow();
  } finally {
    setSending(false);
  }
}

async function sendNow(): Promise<void> {
  const using = chosenProvider();
  const next = turn();
  const sent = structuredClone(unwrap(draft()));
  if (!using || !canUse(using, sent.mode) || !sent.text.trim() || next.problem) return;
  if (activeRun() || newRecipient()) return;
  const used = { provider: using.id, model: chosenModel(), effort: chosenEffort() };
  const common = {
    ...used,
    text: sent.text.trim(),
    prompt: next.prompt,
    context: structuredClone(unwrap(next.context)),
    earlier: next.earlier.map((r) => r.id),
  };
  const continueRunId = continuedRun()?.id ?? null;
  const helpers = sent.helpers && using.helpersReason === null;
  setNotice(null);
  try {
    const id = await ensureThread();
    if (sent.mode === "ask") await call("ask_start", { threadId: id, ...common, target: null });
    else {
      const atOnce = helpers ? sent.helpersAtOnce : null;
      await call("agent_start", {
        ...{ threadId: id, ...common, continueRunId },
        ...{ helpers, helpersAtOnce: atOnce },
      });
    }
    clearSent(id, sent, used);
    await showStarted(id);
  } catch (e) {
    // What was typed stays in the box, so nothing needs to be written again.
    setNotice(message(e));
  }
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
  if (!providers()) await loadProviders();
  const from = draft().provider ? draft() : usual("ask");
  const using = (providers() ?? []).find((p) =>
    from.provider ? p.id === from.provider : canUse(p, "ask"),
  );
  if (!using) throw new AppError("unavailable", unready("ask"));
  const problem = whyNot(using, "ask");
  if (problem) throw new AppError("unavailable", problem);
  if (activeRun()) throw new AppError("invalid", "Wait for the current reply, or stop it first.");
  const { text, attachments, target } = request;
  const next = nextTurn([], { ...emptyDraft(), text, attachments });
  if (next.problem) throw new AppError("invalid", next.problem);
  const model = from.provider ? from.model : null;
  const effort = effortsOf(using, model).find((e) => e === from.effort) ?? null;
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
export const setAnswer = (runId: string, requestId: string, answer: ApprovalAnswer) =>
  patchRun(runId, (r) => {
    const asked = r.approvals.find((q) => q.requestId === requestId);
    if (asked) asked.answer = answer;
  });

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

/** Puts something into an unsent build request. Nothing runs. */
export function prepareBuild(items: ContextAttachment[]): void {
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
        });
      }
      break;
    case "answered": {
      const asked = run.approvals.find((q) => q.requestId === e.requestId);
      if (asked) asked.answer = e.answer;
      break;
    }
    case "state":
      run.state = e.state;
      run.message = e.message;
      if (e.review) run.review = e.review;
      if (e.state === "running") run.startedAt ??= e.at;
      if (!isActive(e.state)) {
        run.endedAt = e.at;
        for (const q of run.approvals) q.answer ??= "expired";
      }
      break;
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
