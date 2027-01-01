/**
 * Looks something up for a question, when whoever answers asks for it. The model only ever
 * writes what to search for. Nagi searches and reads, in views without any sign-in, and then
 * asks the same question again with the pages. Only what the search engine listed is opened.
 */
import { createStore, produce } from "solid-js/store";
import type { AgentRun, ContextAttachment, PageCapture } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { each, engineUrl, LEAST_TEXT, searchFor } from "../handoff/engines";
import { choosePages } from "../handoff/plan";
import { ended } from "../handoff/run";
import { MAX_ATTACHMENTS } from "../notebook/limits";
import { answerPrompt, lookupIn } from "./lookup-words";
import { activeRun, setNotice, showIfOpen, threadId } from "./state";
import { buildPrompt, contextKey, isActive, isSource, MAX_TURN_CHARS } from "./turn";

/** As many pages as a short answer needs, and as many as are tried for that. */
const ENOUGH = 4;
const MOST_TRIED = 8;
const AT_ONCE = 3;
/** Nobody waits for the last slow page. */
const PATIENCE = 15_000;
/** Of one page. An answer in passing should not use up much of anybody's plan. */
const PAGE_CHARS = 8_000;
const SPARE_CHARS = 2_000;

export interface Looking {
  threadId: string;
  step: "search" | "read";
  /** The pages it has read so far. */
  read: number;
}
const [looking, setLooking] = createStore<Record<string, Looking>>({});
export const lookingFor = (runId: string): Looking | undefined => looking[runId];
/** Whether something is being looked up for this conversation, which is not over then. */
export const isLookingUp = (thread: string): boolean =>
  Object.values(looking).some((l) => l.threadId === thread);

class Given extends Error {}

const over = (runId: string) =>
  setLooking(
    produce((all) => {
      delete all[runId];
    }),
  );
/** Gives up. What was asked stays there, and can be looked up later. */
export const stopLookup = over;

/** Waits for a question to end, and looks up what it asks for. */
export async function followLookup(
  place: { workspaceId: string; threadId: string },
  runId: string,
): Promise<void> {
  try {
    const run = await ended(place, runId);
    if (run.state === "done" && lookupIn(run)) await lookUp(run);
  } catch (cause) {
    // The conversation was deleted meanwhile.
    if (!(cause instanceof AppError)) console.error(cause);
  }
}

/** The beginning of a page, in whole paragraphs. */
function beginning(capture: PageCapture, most: number): PageCapture {
  let room = most;
  const blocks = capture.blocks.filter((b, i) => {
    room -= b.text.length + 12;
    return i === 0 || room >= 0;
  });
  if (blocks.length === capture.blocks.length) return capture;
  return { ...capture, blocks, omitted: { ...capture.omitted, truncated: true } };
}

async function readSome(
  urls: string[],
  check: () => void,
  onRead: (n: number) => void,
): Promise<PageCapture[]> {
  const engine = engineUrl();
  const read = new Map<string, PageCapture>();
  let under = 0;
  let late = false;
  const all = each(urls, AT_ONCE, async (address) => {
    if (late || read.size + under >= ENOUGH) return;
    check();
    under += 1;
    try {
      const capture = await call("lookup_read", { address, engine });
      if (late || capture.characters < LEAST_TEXT) return;
      read.set(address, capture);
      onRead(read.size);
    } catch {
      // A page that asks for a person or a sign-in. There are others.
    } finally {
      under -= 1;
    }
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const patience = new Promise<void>((done) => {
    timer = setTimeout(done, PATIENCE);
  });
  await Promise.race([all, patience]).finally(() => clearTimeout(timer));
  late = true;
  check();
  // In the order the search engine gave them.
  return urls.flatMap((u) => read.get(u) ?? []);
}

/** Looks up what a message asks for, and asks the same again with what it found. */
export async function lookUp(run: AgentRun): Promise<void> {
  const words = lookupIn(run);
  if (!words || looking[run.id]) return;
  const { threadId: id, workspaceId } = run;
  setLooking(run.id, { threadId: id, step: "search", read: 0 });
  const check = () => {
    if (!looking[run.id]) throw new Given();
    // Another question was asked meanwhile, and this one is not waited for any more.
    if (threadId() === id && activeRun()) throw new Given();
  };
  try {
    const results = await Promise.all(words.map((w) => searchFor(w, check)));
    check();
    const known = run.context.filter(isSource).map((c) => c.source.url);
    const pages = choosePages(
      results.map((r) => r.found),
      known,
      MOST_TRIED,
    );
    setLooking(run.id, { step: "read" });
    const captures = await readSome(
      pages.map((p) => p.url),
      check,
      (read) => looking[run.id] && setLooking(run.id, { read }),
    );

    const { runs } = await call("thread_open", { workspaceId, threadId: id });
    const at = runs.findIndex((r) => r.id === run.id);
    if (at < 0 || at < runs.length - 1 || runs.some((r) => isActive(r.state))) throw new Given();
    check();
    const earlier = runs.filter((r) => run.earlier.includes(r.id));
    const used = runs
      .flatMap((r) => r.context)
      .flatMap((c) => (isSource(c) ? [Number(c.label.slice(1))] : []));
    const highest = Math.max(0, ...used.filter(Number.isFinite));
    const free = MAX_TURN_CHARS - SPARE_CHARS - buildPrompt(run.text, run.context, earlier).length;
    const most = Math.min(PAGE_CHARS, Math.floor(free / Math.max(1, captures.length)));
    const have = new Set(run.context.map(contextKey));
    const found = captures
      .slice(0, Math.max(0, MAX_ATTACHMENTS - run.context.length))
      .filter((c) => most > LEAST_TEXT && !have.has(`page:${c.id}`))
      .map((c) => beginning(c, most))
      .map(
        (c, i): ContextAttachment => ({
          ...{ kind: "page", id: c.id, title: c.source.title, label: `S${highest + 1 + i}` },
          ...{ source: c.source, tabId: "", blocks: c.blocks, omitted: c.omitted },
        }),
      );
    const context = [...run.context, ...found];
    const labels = found.flatMap((c) => (isSource(c) ? [c.label] : []));
    const offline = words.length > 0 && results.every((r) => !r.answered);
    await call("ask_start", {
      ...{ threadId: id, provider: run.provider, model: run.model, effort: run.effort },
      text: run.text,
      prompt:
        run.text +
        answerPrompt(words, labels, offline) +
        buildPrompt(run.text, context, earlier).slice(run.text.length),
      context,
      earlier: run.earlier,
      target: null,
    });
    await showIfOpen(id);
  } catch (cause) {
    if (cause instanceof Given) return;
    if (!(cause instanceof AppError)) console.error(cause);
    if (threadId() === id) {
      setNotice(cause instanceof AppError ? cause.message : "That could not be looked up.");
    }
  } finally {
    over(run.id);
  }
}
