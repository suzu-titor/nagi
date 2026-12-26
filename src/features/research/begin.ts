/** Starts a research from a question: its title, its sources, and the message that is sent. */
import { unwrap } from "solid-js/store";
import { session, workspace } from "../../lib/app-state";
import type { Chosen, Research, ResearchSource } from "../../lib/commands/research";
import type { Thread } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import {
  chosenEffort,
  chosenModel,
  chosenProvider,
  openThread,
  patchDraft,
  prepareCaptures,
  send,
  setNotice,
  threadId,
} from "../conversation";
import { handoffOf } from "../handoff/state";
import { freshCover } from "../notebook/library";
import { loadNotebooks, notebooks } from "../notebook/pages";
import { showPanel } from "../shell/view";
import { COMPARE, gather } from "./ask";
import { openResearch } from "./place";
import { asDraft, chosenSources, clearQuestion, message, namesOf, question } from "./question";
import { attempt, loadAll } from "./state";

/** Ways to begin that are only words, so they can be changed before they are sent. */
export const WAYS = [
  {
    name: "Summarize",
    title: "Summary of",
    least: 1,
    text: "Summarize these sources: what matters most in each, and what they say together",
  },
  { name: "Compare", title: "Comparing", least: 2, text: COMPARE },
  {
    name: "Find the open questions",
    title: "Open questions in",
    least: 1,
    text: "Find the open questions in these sources: what they leave out, and where they are not sure",
  },
  {
    name: "Outline",
    title: "Outline from",
    least: 1,
    text: "Write an outline from these sources, with the points in the order a reader needs them",
  },
] as const;
export type Way = (typeof WAYS)[number];

export const wayOf = (text: string): Way | undefined => WAYS.find((w) => text.includes(w.text));
/** What someone wrote themselves stays, above the words of the way that was chosen. */
export function beginWith(way: Way, text: string): string {
  const own = WAYS.reduce((left, w) => left.replace(w.text, ""), text).trim();
  return [own, way.text].filter(Boolean).join("\n");
}

const MAX_TITLE = 64;
const shorten = (text: string) => {
  if (text.length <= MAX_TITLE) return text;
  const cut = text.slice(0, MAX_TITLE);
  // Languages without spaces are cut where they are too long.
  const end = cut.lastIndexOf(" ");
  return `${cut.slice(0, end > MAX_TITLE / 2 ? end : MAX_TITLE - 1).replace(/[\s,;:.(–-]+$/, "")}…`;
};

/** A name for a research: the question, or as much of it as a cover has room for. */
export function titleFrom(text: string, chosen: readonly Pick<Chosen, "title">[] = []): string {
  const way = wayOf(text);
  const own = way ? beginWith(way, text).replace(way.text, "") : text;
  const line =
    own
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .find(Boolean) ?? "";
  if (!line) {
    const [first] = chosen;
    if (!way || !first) return "Untitled research";
    const more = chosen.length > 1 ? ` and ${chosen.length - 1} more` : "";
    return `${shorten(`${way.title} ${first.title}`)}${more}`;
  }
  // The first sentence, when there is more. "e.g. this" is not the end of one.
  const [sentence = line] = line.match(/^.{8,}?(?:[.?!](?=\s+\p{Lu}|\s*$)|[。？！])/u) ?? [];
  const title = shorten(sentence.length <= MAX_TITLE ? sentence : line).replace(/(?<!\.)\.$/, "");
  return title.charAt(0).toLocaleUpperCase() + title.slice(1);
}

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
    ...{ provider: using.id, model: chosenModel(draft), effort: chosenEffort(draft) },
  };
  const items = structuredClone(message().context.map((c) => unwrap(c)));
  const sources = structuredClone(chosenSources().map((s) => unwrap(s)));
  const done = await attempt("The research could not be started.", async () => {
    const { startInquiry } = await import("../handoff/inquiry");
    const id = await startInquiry({
      ...{ from: null, workspaceId, text, topic: text },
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

/** Makes the research, takes the chosen things in, opens it and asks. False when it did not start. */
export async function begin(): Promise<boolean> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return false;
  const { text: typed, chosen, provider, model, effort } = structuredClone(unwrap(question));
  const text = typed.trim();
  if (question.web) return beginLooking(workspaceId, text);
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
    await send();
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
