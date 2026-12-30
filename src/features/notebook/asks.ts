/** What was asked from inside a page, and the replies that wait for a decision. */
import { createStore, produce, unwrap } from "solid-js/store";
import type {
  AgentRun,
  ContextAttachment,
  Note,
  NoteTarget,
  PageSource,
} from "../../lib/contracts";
import {
  askNow,
  conversation,
  noteToAttachment,
  runById,
  runs,
  setOutcome,
  toNote,
} from "../conversation";
import { canUse, draft, loadProviders, providers } from "../conversation/state";
import { CITE, citedIn, fitted } from "./cite";
import { nameOf, tell } from "./pages";
import { type Action, REQUESTS } from "./requests";

export interface PageAsk {
  id: string;
  noteId: string;
  action: NoteTarget["action"];
  /** The passage as it read when asked, or empty when the whole page was meant. */
  original: string;
  /** What could not be part of the question, in whole sentences. Until Nagi closes. */
  aside?: string | null;
  /** Null until the conversation has taken the question. */
  runId: string | null;
  error: string | null;
  /** False once the passage is no longer in the page as it was. */
  found: boolean;
  /** Decided here. Hides it before the decision is saved. */
  settled: boolean;
  /** Kept so a question that could not be sent does not have to be typed again. */
  request: Parameters<typeof askNow>[0] | null;
}

/** The name of who gets a question from a page, as `askNow` chooses it. Null when it is not known. */
export function recipient(): string | null {
  const chosen = draft().provider;
  const using = providers()?.find((p) => (chosen ? p.id === chosen : canUse(p, "ask")));
  return using?.name ?? null;
}
export const providerName = (id: AgentRun["provider"]) =>
  providers()?.find((p) => p.id === id)?.name ?? null;
/** Finds out who can answer, so it can be said before anything is sent. */
export function meetProviders(): void {
  if (!providers()) void loadProviders().catch(() => {});
}

const [asks, setAsks] = createStore<PageAsk[]>([]);
/** Freshly started asks whose proposal should be scrolled into view when it appears. */
const fresh = new Set<string>();

/** Replies without words that were asked for again, so they are nobody's any more. */
const tried = new Set<string>();

export { asks };

export function takeFresh(id: string): boolean {
  return fresh.delete(id);
}

const patch = (id: string, change: Partial<PageAsk>) => setAsks((a) => a.id === id, change);
const drop = (id: string) => setAsks((all) => all.filter((a) => a.id !== id));
export const setFound = (id: string, found: boolean) => patch(id, { found });

/** Replies on this page that wait for a decision, and questions on their way. */
export const openAsks = (noteId: string) =>
  asks.filter((a) => {
    if (a.noteId !== noteId || a.settled) return false;
    return a.runId === null || runById(a.runId)?.target?.outcome === "open";
  });

/** Finds the replies that belong to a page, whatever conversation they are in, also after a restart. */
export function adoptRuns(noteId: string): void {
  for (const run of [...runs(), ...conversation.aside]) {
    const target = run.target;
    if (target?.noteId !== noteId || target.outcome !== "open") continue;
    if (tried.has(run.id) || asks.some((a) => a.runId === run.id)) continue;
    const sent = asks.find(
      (a) =>
        a.runId === null &&
        a.error === null &&
        a.noteId === noteId &&
        a.action === target.action &&
        a.original === target.original,
    );
    if (sent) patch(sent.id, { runId: run.id });
    else {
      const { action, original } = target;
      const known = { id: run.id, runId: run.id, noteId, action, original };
      setAsks(asks.length, { ...known, error: null, found: true, settled: false, request: null });
    }
  }
}

/** A short name for a piece of text, so two passages of one page stay apart. */
const nameFor = (text: string) => {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 33 + text.charCodeAt(i)) >>> 0;
  return hash.toString(36);
};

/** Part of a page, with only the sources that part cites. */
export const partOf = (note: Note, content: string): ContextAttachment => ({
  kind: "note",
  id: `${note.id}:${nameFor(content)}`,
  title: nameOf(note),
  content,
  sources: citedIn(content, unwrap(note).sources),
  part: true,
});

async function send(ask: PageAsk): Promise<void> {
  if (!ask.request) return;
  patch(ask.id, { error: null });
  try {
    const runId = await askNow(structuredClone(unwrap(ask.request)));
    if (!asks.some((a) => a.runId === runId)) patch(ask.id, { runId });
  } catch (cause) {
    patch(ask.id, { error: cause instanceof Error ? cause.message : String(cause) });
  }
}

function start(
  noteId: string,
  action: Action,
  original: string,
  text: string,
  attachments: ContextAttachment[],
  aside: string | null = null,
): string {
  const ask: PageAsk = {
    id: crypto.randomUUID(),
    ...{ noteId, action, original, aside, runId: null, error: null, found: true, settled: false },
    request: { text, attachments, target: { noteId, original, action, outcome: "open" } },
  };
  fresh.add(ask.id);
  setAsks(asks.length, ask);
  void send(ask);
  return ask.id;
}

/** Asks about a passage, or about the whole page when it is empty. Returns the ask's id. */
export function startAsk(note: Note, action: Action, original: string, question = ""): string {
  const words = original ? REQUESTS.passage : REQUESTS.page;
  return start(note.id, action, original, action === "ask" ? question : words[action], [
    original ? partOf(note, original) : noteToAttachment(structuredClone(unwrap(note))),
  ]);
}

/** Asks for a summary of other texts, to arrive in this page. `aside` says what was left out. */
export const startSummary = (
  note: Note,
  attachments: ContextAttachment[],
  text: string,
  aside: string | null,
): string => start(note.id, "summary", "", text, attachments, aside);

export const askAgain = (id: string) => {
  const ask = asks.find((a) => a.id === id);
  if (!ask) return;
  const run = ask.runId ? runById(ask.runId) : undefined;
  // After a restart the question is only in the reply that did not come.
  const request = ask.request ?? questionOf(run);
  if (!request) return;
  if (run) {
    tried.add(run.id);
    void setOutcome(run.id, "dismissed").catch(() => {});
  }
  patch(id, { runId: null, request });
  void send({ ...ask, request });
};
const questionOf = (run: AgentRun | undefined): PageAsk["request"] =>
  run?.target
    ? {
        text: run.text,
        attachments: unwrap(run.context),
        target: { ...run.target, outcome: "open" },
      }
    : null;

export async function settle(id: string, outcome: "replaced" | "inserted" | "dismissed") {
  const ask = asks.find((a) => a.id === id);
  if (!ask) return;
  if (!ask.runId) {
    drop(id);
    return;
  }
  patch(id, { settled: true });
  try {
    await setOutcome(ask.runId, outcome);
  } catch (cause) {
    // A reply that was used stays hidden: its text is already in the page.
    if (outcome === "dismissed") patch(id, { settled: false });
    tell(cause, "Nagi could not save what you chose.");
  }
}

/**
 * Turns a reply into text for a page. Passages it cites become sources, the
 * page's own markers stay, and markers that lead nowhere are dropped.
 */
export function replyForPage(
  text: string,
  context: AgentRun["context"],
  have: readonly PageSource[],
): { body: string; sources: PageSource[] } {
  const made = toNote(text, context);
  const known = new Set([...have, ...made.sources].map((s) => s.id));
  const body = made.body.replace(CITE, (marker, id: string) => (known.has(id) ? marker : ""));
  return fitted(body, made.sources, have);
}

/** For tests. */
export const resetAsks = () => {
  fresh.clear();
  tried.clear();
  setAsks(produce((all) => void all.splice(0)));
};
