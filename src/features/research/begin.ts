/** Starts a research from a question: its title, its sources, and the message that is sent. */
import { unwrap } from "solid-js/store";
import { session, workspace } from "../../lib/app-state";
import type { Chosen, Research, ResearchSource } from "../../lib/commands/research";
import type { Notebook, Thread } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { askMain, isMain } from "../../lib/windows";
import {
  chosenProvider,
  openThread,
  patchDraft,
  pickedEffort,
  pickedModel,
  prepareCaptures,
  send,
  setNotice,
  threadId,
  whyNot,
} from "../conversation";
import { coverIn, NAME_IT } from "../conversation/cover-line";
import { labeled, pageMeant, wordsAbout } from "../handoff/plan";
import { ended } from "../handoff/run";
import { handoffOf } from "../handoff/state";
import { freshCover } from "../notebook/library";
import { loadNotebooks, notebooks } from "../notebook/pages";
import { showPanel } from "../shell/view";
import { aimOf } from "./aim";
import { gather } from "./ask";
import { bookOf, nameResearch } from "./naming";
import { openResearch } from "./place";
import {
  asDraft,
  chosenSources,
  clearQuestion,
  looksUp,
  message,
  namesOf,
  question,
} from "./question";
import { attempt, loadAll } from "./state";
import { titleFrom } from "./title";
import type { Way } from "./ways";

/** The one place where Research makes a conversation by itself. */
const newConversation = (workspaceId: string): Promise<Thread> =>
  call("thread_create", { workspaceId, origin: "research" });

/** Puts what was chosen into a research, in its order. */
export async function addChosen({ id, workspaceId }: Research): Promise<ResearchSource[]> {
  const added: ResearchSource[] = [];
  for (const source of structuredClone(chosenSources().map((s) => unwrap(s)))) {
    const done = await call("research_source_add", { workspaceId, researchId: id, source });
    added.push(done.source);
  }
  return added;
}

/** The same, for a question that Nagi searches the web for. It opens while that begins. */
async function beginLooking(workspaceId: string, text: string): Promise<boolean> {
  const draft = asDraft();
  const using = chosenProvider(draft);
  if (!using) return false;
  const who = {
    ...{ provider: using.id, model: pickedModel(draft), effort: pickedEffort(draft) },
  };
  const items = structuredClone(message().context.map((c) => unwrap(c)));
  const sources = structuredClone(chosenSources().map((s) => unwrap(s)));
  const done = await attempt("The research could not be started.", async () => {
    const { startInquiry } = await import("../handoff/inquiry");
    const id = await startInquiry({
      ...{ from: null, workspaceId, text, topic: aimOf(text) },
      ...{ items, sources, who },
    });
    clearQuestion();
    const researchId = handoffOf(id)?.researchId;
    if (!researchId || session.layout !== "research") return true;
    await Promise.all([loadAll(), loadNotebooks(workspaceId)]);
    await openResearch(researchId);
    return true;
  });
  return done === true;
}

/**
 * Sets Nagi looking in a research that is there already, for its question or else its title.
 * False when nobody can answer now, or when it did not start.
 */
export async function lookInto(
  research: Research,
  /** The person chose the cover, so it stays. */
  covered = false,
): Promise<boolean> {
  const draft = asDraft();
  const using = chosenProvider(draft);
  if (!using || whyNot(using, "ask")) return false;
  const { workspaceId, title, question: asked } = research;
  const text = asked.trim() || title;
  const done = await attempt("The research could not be started.", async () => {
    const { startInquiry } = await import("../handoff/inquiry");
    await startInquiry({
      ...{ from: null, workspaceId, text, topic: aimOf(text), items: [] },
      who: { provider: using.id, model: pickedModel(draft), effort: pickedEffort(draft) },
      ...{ into: { ...research }, covered },
    });
    return true;
  });
  return done === true;
}

/** Names it once the answer is there, whose last line says how. */
export async function nameFrom(
  research: Research,
  threadId: string,
  runId: string,
  text: string,
  book: Notebook | undefined,
): Promise<void> {
  if (!isMain()) return askMain("nameFrom", research, threadId, runId, text, book);
  const { id, workspaceId, title } = research;
  const run = await ended({ workspaceId, threadId }, runId);
  const last = run.transcript.findLast((i) => i.kind === "text");
  const named = last?.kind === "text" ? coverIn(last.text) : null;
  if (!named) return;
  await nameResearch({ workspaceId, researchId: id, threadId }, named, { text, title }, book);
}

/** Makes the research, takes the chosen things in, opens it and asks. False when it did not start. */
export async function begin(): Promise<boolean> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return false;
  const { text: typed, chosen, provider, model, effort } = structuredClone(unwrap(question));
  const text = typed.trim();
  if (looksUp()) return beginLooking(workspaceId, text);
  const done = await attempt("The research could not be started.", async () => {
    const { color, symbol, texture } = freshCover(notebooks);
    const research = await call("research_create", {
      ...{ workspaceId, title: titleFrom(text, chosen), question: text.slice(0, 2_000) },
      ...{ color, symbol, texture },
    });
    let thread: Thread | undefined;
    let sources: ResearchSource[];
    try {
      sources = await addChosen(research);
      thread = await newConversation(workspaceId);
      await call("research_set_thread", { workspaceId, id: research.id, threadId: thread.id });
    } catch (cause) {
      // The question is still in its field. Half a research would only be in the way.
      const { id, notebookId } = research;
      if (thread) {
        await call("thread_delete", { threadId: thread.id }).catch(() => {});
      }
      await call("research_delete", { workspaceId, id }).catch(() => {});
      if (notebookId) {
        await call("notebook_delete", { workspaceId, id: notebookId }).catch(() => {});
      }
      throw cause;
    }
    await Promise.all([loadAll(), loadNotebooks(workspaceId)]);
    await openResearch(research.id);
    if (threadId() !== thread.id) await openThread(thread.id);
    showPanel("agent");
    const { fitted, said } = await gather(sources, true);
    // Switching modes while sources were read must never transfer or submit the question elsewhere.
    if (session.layout !== "research" || threadId() !== thread.id) return false;
    // From here it is a message like any other: what keeps it from going is said beside it.
    const whole = !fitted.length || prepareCaptures(fitted, "");
    patchDraft({ mode: "ask", text, ...(provider ? { provider, model, effort } : {}) });
    if (!whole) return true;
    clearQuestion();
    const book = await bookOf(research).catch(() => undefined);
    const attached = fitted.map((c, i) => ({
      ...{ kind: c.scope, id: c.id, title: c.source.title, label: `S${i + 1}` },
      ...{ source: c.source, tabId: "", blocks: c.blocks, omitted: c.omitted },
    }));
    const page = labeled(attached, pageMeant(text, attached));
    const run = await send(page ? `${NAME_IT}\n${wordsAbout(page)}` : NAME_IT);
    if (run) void nameFrom(research, thread.id, run, text, book).catch(() => {});
    if (said) setNotice(said);
    return true;
  });
  return done === true;
}

export const needs = (way: Way, count: number, chosen: readonly Chosen[]): string | null => {
  if (count >= way.least) return null;
  if (!count) return `Add what this is about first.`;
  return `Comparing needs one more source beside ${namesOf(chosen)}.`;
};
