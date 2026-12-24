import { createMemo, createRoot, createSignal } from "solid-js";
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import { saveSession, session, setSession, workspace } from "../../lib/app-state";
import type {
  AgentEvent,
  AgentItem,
  AgentProvider,
  AgentRun,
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
import { withAttachment } from "./attachments";
import { contextKey, isActive, nextLabel, nextTurn } from "./turn";

const DRAFT_DELAY = 400;
const MAX_EARLY = 1_000;

export const emptyDraft = (): ThreadDraft => ({
  text: "",
  attachments: [],
  mode: "ask",
  provider: null,
  model: null,
  helpers: true,
  left: [],
  withReading: false,
});

/** The open conversation, shared by every surface, and the list it is in. */
export const [conversation, setConversation] = createStore<{
  open: ThreadContent | null;
  /** Used until a first message or attachment makes a thread. */
  loose: ThreadDraft;
  list: ThreadSummary[];
}>({ open: null, loose: emptyDraft(), list: [] });

export const [providers, setProviders] = createSignal<AgentProvider[] | null>(null);
/** Something the person should know about the message being written. */
export const [notice, setNotice] = createSignal<string | null>(null);
export const [sending, setSending] = createSignal(false);
/** Goes up when a surface should put the keyboard in the message box. */
export const [composerFocus, setComposerFocus] = createSignal(0);
export const focusComposer = () => setComposerFocus((n) => n + 1);
let focused = 0;
/** True once for each request, so a composer that comes back does not take the keyboard. */
export function takeFocus(): boolean {
  if (composerFocus() === focused) return false;
  focused = composerFocus();
  return true;
}

export const threadId = () => conversation.open?.thread.id ?? null;
export const runs = () => conversation.open?.runs ?? [];
export const draft = () => conversation.open?.draft ?? conversation.loose;
export const activeRun = () => runs().find((r) => isActive(r.state));
export const turn = createRoot(() => createMemo(() => nextTurn(runs(), draft())));

/** Every run on screen, helpers' included. */
export function runById(id: string): AgentRun | undefined {
  const open = conversation.open;
  if (!open) return undefined;
  return (
    open.runs.find((r) => r.id === id) ??
    open.helpers.flatMap((h) => h.runs).find((r) => r.id === id)
  );
}

/* Loading -------------------------------------------------------------- */

let loads = 0;
/** Events for runs that are not loaded yet. */
let early: AgentEvent[] = [];

async function load(id: string): Promise<void> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return;
  loads += 1;
  const mine = loads;
  const content = await call("thread_open", { workspaceId, threadId: id });
  if (mine !== loads || workspace()?.id !== workspaceId) return;
  // What is being typed is newer than what was saved.
  if (threadId() === id) content.draft = structuredClone(unwrap(draft()));
  setConversation("open", reconcile(content, { key: "id" }));
  const waiting = early;
  early = [];
  for (const e of waiting) receive(e);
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

/** Opens a conversation on every surface. */
export async function openThread(id: string): Promise<void> {
  if (threadId() !== id) {
    await flushDraft();
    setNotice(null);
  }
  await load(id);
  if (threadId() === id && !conversation.open?.thread.parentThreadId) remember(id);
}

/** An empty conversation. Nothing is saved until something is written. */
export async function newThread(): Promise<void> {
  await flushDraft();
  loads += 1;
  setNotice(null);
  setConversation({ open: null, loose: { ...emptyDraft(), ...choices(), mode: usualMode() } });
  remember(null);
}

/** The provider carries over to a new conversation. Its content does not. */
const choices = () => {
  const { provider, model, helpers } = draft();
  return { provider, model, helpers };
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

/** Runs when a project opens or closes. */
export async function showWorkspace(): Promise<void> {
  loads += 1;
  early = [];
  setNotice(null);
  setConversation({ open: null, loose: { ...emptyDraft(), mode: usualMode() }, list: [] });
  if (!workspace()) return;
  await refreshList();
  const id = session.threadId;
  if (!id) return;
  try {
    await load(id);
  } catch (e) {
    // It was temporary, or was deleted.
    if (!(e instanceof AppError && e.code === "not_found")) throw e;
    remember(null);
  }
}

let creating: Promise<string> | null = null;
/** The open conversation, made now if there is none. */
export function ensureThread(): Promise<string> {
  const open = threadId();
  if (open) return Promise.resolve(open);
  creating ??= (async () => {
    const workspaceId = workspace()?.id;
    if (!workspaceId) throw new AppError("invalid", "Open a project first.");
    const thread = await call("thread_create", { workspaceId });
    if (workspace()?.id !== workspaceId) throw new AppError("invalid", "The project was closed.");
    loads += 1;
    setConversation({
      open: { thread, draft: structuredClone(unwrap(conversation.loose)), runs: [], helpers: [] },
      loose: emptyDraft(),
    });
    remember(thread.id);
    queueDraft();
    return thread.id;
  })().finally(() => {
    creating = null;
  });
  return creating;
}

/* Drafts --------------------------------------------------------------- */

let timer: ReturnType<typeof setTimeout> | undefined;
let waiting: { threadId: string; draft: ThreadDraft } | null = null;
let writing: Promise<unknown> = Promise.resolve();

function queueDraft(): void {
  const id = threadId();
  if (!id) return;
  waiting = { threadId: id, draft: structuredClone(unwrap(draft())) };
  clearTimeout(timer);
  timer = setTimeout(() => void flushDraft().catch(() => {}), DRAFT_DELAY);
}

export function flushDraft(): Promise<unknown> {
  clearTimeout(timer);
  const next = waiting;
  waiting = null;
  if (next) {
    writing = writing
      .catch(() => {})
      .then(() => call("thread_save_draft", next))
      .catch((e) => {
        waiting ??= next;
        throw e;
      });
  }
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
    if (patch.text || patch.attachments?.length) void ensureThread().catch(() => {});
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

/** Takes something off the next message, whether it is new or from before. */
export function removeContext(key: string): void {
  const now = draft();
  const mine = now.attachments.some((a) => contextKey(a) === key);
  if (mine) patchDraft({ attachments: now.attachments.filter((a) => contextKey(a) !== key) });
  else patchDraft({ left: [...now.left, key] });
}

export function addCapture(capture: PageCapture): boolean {
  return addContext({
    kind: capture.scope,
    id: capture.id,
    title: capture.source.title.trim() || capture.source.url,
    label: nextLabel(runs(), draft()),
    source: capture.source,
    tabId: capture.tabId,
    blocks: capture.blocks,
    omitted: capture.omitted,
  });
}

/* Sending -------------------------------------------------------------- */

export const canUse = (p: AgentProvider, mode: RunMode) =>
  p.available && (mode === "build" || p.readingReason === null);

/** The chosen provider. Never another one in its place. */
export function chosenProvider(): AgentProvider | undefined {
  const all = providers() ?? [];
  const { provider, mode } = draft();
  if (provider) return all.find((p) => p.id === provider);
  return all.find((p) => canUse(p, mode));
}

/** Who already has the earlier part of this conversation, when that is someone else. */
export function newRecipient(): AgentProvider | undefined {
  const using = chosenProvider();
  const last = runs().at(-1);
  const shares = turn().earlier.length + turn().carried.length > 0;
  return using && last && shares && last.provider !== using.id ? using : undefined;
}

export async function loadProviders(): Promise<void> {
  setProviders(await call("agent_providers"));
}

/** The run whose undecided changes the next build carries on from. */
export function continuedRun(): AgentRun | undefined {
  const open = runs().findLast((r) => r.mode === "build" && r.review === "open");
  return open && !draft().left.includes(`copy:${open.id}`) ? open : undefined;
}

export async function send(): Promise<void> {
  const using = chosenProvider();
  const now = draft();
  const next = turn();
  if (!using || !now.text.trim() || next.problem || activeRun() || sending()) return;
  setSending(true);
  setNotice(null);
  try {
    const id = await ensureThread();
    const common = {
      threadId: id,
      provider: using.id,
      model: now.model,
      text: now.text.trim(),
      prompt: next.prompt,
      context: structuredClone(unwrap(next.context)),
    };
    if (now.mode === "ask") await call("ask_start", { ...common, target: null });
    else {
      const from = continuedRun()?.id ?? null;
      await call("agent_start", { ...common, continueRunId: from, helpers: now.helpers });
    }
    if (threadId() !== id) return;
    patchDraft({ text: "", attachments: [], withReading: false });
    await Promise.all([load(id), refreshList()]);
  } catch (e) {
    // What was typed stays in the box, so nothing needs to be written again.
    setNotice(e instanceof Error ? e.message : String(e));
  } finally {
    setSending(false);
  }
}

/**
 * Asks about something straight away, in the open conversation, and leaves the
 * message being written alone. Returns the run that will hold the reply.
 */
export async function askNow(request: {
  text: string;
  attachments: ContextAttachment[];
  target: NoteTarget | null;
}): Promise<string> {
  if (!providers()) await loadProviders();
  const using = (providers() ?? []).find((p) =>
    draft().provider ? p.id === draft().provider : canUse(p, "ask"),
  );
  if (!using || !canUse(using, "ask")) {
    throw new AppError(
      "unavailable",
      using?.readingReason ?? using?.reason ?? "No provider is ready.",
    );
  }
  if (activeRun()) throw new AppError("invalid", "Wait for the current reply, or stop it first.");
  const id = await ensureThread();
  const next = nextTurn(runs(), {
    ...draft(),
    ...request,
    mode: "ask",
  });
  if (next.problem) throw new AppError("invalid", next.problem);
  const run = await call("ask_start", {
    threadId: id,
    provider: using.id,
    model: draft().model,
    text: request.text,
    prompt: next.prompt,
    context: structuredClone(unwrap(next.context)),
    target: request.target,
  });
  await Promise.all([load(id), refreshList()]);
  return run;
}

export async function setOutcome(runId: string, outcome: NoteTarget["outcome"]): Promise<void> {
  await call("run_set_outcome", { runId, outcome });
  setConversation(
    "open",
    "runs",
    (r) => r.id === runId,
    "target",
    (t) => (t ? { ...t, outcome } : t),
  );
}

/** Puts something into an unsent build request. Nothing runs. */
export function prepareBuild(items: ContextAttachment[]): void {
  patchDraft({ mode: "build", withReading: false });
  items.forEach(addContext);
  focusComposer();
}

/* Events --------------------------------------------------------------- */

function append(items: AgentItem[], item: AgentItem): void {
  const last = items.at(-1);
  if (item.kind === "text" && last?.kind === "text") last.text += item.text;
  else items.push(item);
}

export function applyEvent(run: AgentRun, e: AgentEvent): void {
  if ("seq" in e) {
    // The run was loaded with this item already in it.
    if (e.seq <= run.seq) return;
    run.seq = e.seq;
  }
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
      if (!isActive(e.state)) {
        run.endedAt = e.at;
        for (const q of run.approvals) q.answer ??= "expired";
      }
      break;
  }
}

export function receive(e: AgentEvent): void {
  if (e.kind === "state") {
    setConversation("list", (t) => t.id === e.threadId, "state", e.state);
  }
  const open = conversation.open;
  const here =
    open && (open.thread.id === e.threadId || open.helpers.some((h) => h.thread.id === e.threadId));
  if (!here) return;
  if (!runById(e.runId)) {
    early = [...early.slice(1 - MAX_EARLY), e];
    return;
  }
  setConversation(
    produce((all) => {
      const lists = [all.open?.runs ?? [], ...(all.open?.helpers ?? []).map((h) => h.runs)];
      const run = lists.flat().find((r) => r.id === e.runId);
      if (run) applyEvent(run, e);
    }),
  );
}

export async function attachConversationEvents(): Promise<() => void> {
  const reload = (id: string) => {
    if (threadId() === id) void load(id).catch(() => {});
    void refreshList().catch(() => {});
  };
  const stops = await Promise.all([
    on("agent:event", (e) => {
      receive(e);
      // The saved run knows whether there is anything to review.
      if (e.kind === "state" && !isActive(e.state)) reload(e.threadId);
    }),
    on("thread:changed", (e) => {
      if (e.workspaceId === workspace()?.id) reload(e.threadId);
    }),
  ]);
  return () => {
    for (const stop of stops) stop();
  };
}
