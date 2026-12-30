/**
 * A research that looks things up: it plans its searches, asks the search engine, reads what
 * it found and writes that up. It goes on wherever the person is. The model only ever writes
 * text. Nagi searches and reads, in views without any sign-in, and keeps each page as a source.
 */
import { unwrap } from "solid-js/store";
import { settings, workspace } from "../../lib/app-state";
import type { FoundPage, Handoff, NextBuild } from "../../lib/commands/handoffs";
import type { NewSource, Research, ResearchSource } from "../../lib/commands/research";
import type { AgentRun, ContextAttachment } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { allEngines, SEARCH, searchWith } from "../../lib/prefs/search";
import { askMain, isMain } from "../../lib/windows";
import { showToast } from "../../ui";
import { noteToAttachment } from "../conversation/attachments";
import { toNote } from "../conversation/citations";
import { emptyDraft } from "../conversation/state";
import { isSource, nextTurn, replyText } from "../conversation/turn";
import { fitted } from "../notebook/cite";
import { freshCover } from "../notebook/library";
import { createPage, loadNotebooks, notebooks } from "../notebook/pages";
import { captureOf, fitTexts } from "../research/ask";
import { add, fromCapture } from "../research/collect";
import { pagesIn } from "../research/from-talk";
import { bookOf, nameResearch } from "../research/naming";
import { loadAll, loaded, loadSources } from "../research/state";
import { titleFrom } from "../research/title";
import { siteName } from "../shell/sites";
import {
  addressesIn,
  choosePages,
  isReport,
  labeled,
  type PageAbout,
  pageMeant,
  planPrompt,
  REPORT_TEXT,
  readPlan,
  reportPrompt,
  unclearThis,
  waiting,
} from "./plan";
import { ended } from "./run";
import { addHandoff, handoffOf, save, update } from "./state";

/** As many pages with text as a report needs, and as many as it tries for that. */
const ENOUGH = 8;
const MOST_TRIED = 14;
const READ_AT_ONCE = 3;
const SEARCH_AT_ONCE = 2;
/** Less than this is a notice about cookies or a page that did not load. */
const LEAST_TEXT = 400;
/** Asked in turn when the person's own engine gives nothing, as with a check for robots. */
const OTHER_ENGINES = ["https://duckduckgo.com/?q=%s", "https://search.brave.com/search?q=%s"];

class Stopped extends Error {}

export interface Request {
  /** The conversation it was asked for in, or null. */
  from: string | null;
  workspaceId: string;
  text: string;
  title?: string;
  original?: string;
  /** What the words say it is about, or an empty string. */
  topic: string;
  /** Pages and notes that go along. */
  items: ContextAttachment[];
  /** What the research has from the start, when that is not simply the pages among them. */
  sources?: NewSource[];
  who: Handoff["detail"]["who"];
  /** Goes on in this research instead of making one. */
  into?: Research;
  /** The person chose the cover, so it stays. */
  covered?: boolean;
  /** What is built from it once it is written. */
  next?: Omit<NextBuild, "items">;
}

const itemOf = (id: string): Handoff => {
  const item = handoffOf(id);
  if (!item) throw new Stopped();
  return item;
};
const check = (id: string): Handoff => {
  const item = itemOf(id);
  if (item.state !== "working") throw new Stopped();
  return item;
};

async function makeResearch(r: Request): Promise<Research> {
  const { workspaceId } = r;
  const title = r.title ?? titleFrom(r.topic || r.text);
  const { color, symbol, texture } = freshCover(notebooks);
  return call("research_create", {
    ...{ workspaceId, title, question: r.text.slice(0, 2_000) },
    ...{ color, symbol, texture },
  });
}

/**
 * Makes the research and its conversation, and sets it going. Returns once it is on its way.
 * The main window does all this for the others, so that it goes on when they are closed.
 */
export async function startInquiry(r: Request): Promise<string> {
  if (!isMain()) return askMain("startInquiry", r);
  const { workspaceId } = r;
  const research = r.into ?? (await makeResearch(r));
  let { threadId } = research;
  try {
    if (!threadId) {
      threadId = (await call("thread_create", { workspaceId, origin: "research" })).id;
      await call("research_set_thread", { workspaceId, id: research.id, threadId });
    }
    for (const source of r.sources ?? pagesIn([{ context: r.items }])) {
      await call("research_source_add", { workspaceId, researchId: research.id, source });
    }
    const id = crypto.randomUUID();
    await addHandoff({
      ...{ id, kind: "research", fromThreadId: r.from, workspaceId, threadId },
      ...{ researchId: research.id, text: r.text, state: "working", createdAt: Date.now() },
      detail: {
        ...{
          title: research.title,
          original: r.original,
          briefTitle: r.into ? undefined : r.title,
          step: "plan",
          runId: null,
          who: r.who,
        },
        ...{ searches: [], engine: null, needs: null, noteId: null, problem: null },
        // Pages come back as its sources. What was said and noted would be lost on the way.
        next: r.next ? { ...r.next, items: keptFor(r.items) } : null,
        pages: addressesIn(r.text).map(waiting),
        about: pageMeant(r.text, r.items),
      },
    });
    given.set(id, r.items);
    if (r.covered) covered.add(id);
    void carryOn(id);
    if (workspace()?.id === workspaceId) {
      void loadAll().catch(() => {});
      void loadNotebooks(workspaceId).catch(() => {});
    }
    return id;
  } catch (cause) {
    // The message goes back into its box. Half a research would only be in the way.
    if (!r.into) {
      const { id, notebookId } = research;
      if (threadId) await call("thread_delete", { threadId }).catch(() => {});
      await call("research_delete", { workspaceId, id }).catch(() => {});
      if (notebookId) {
        await call("notebook_delete", { workspaceId, id: notebookId }).catch(() => {});
      }
    }
    throw cause;
  }
}

/** What came along with a request that has not been sent yet. */
const given = new Map<string, ContextAttachment[]>();
const covered = new Set<string>();

const problemOf = (cause: unknown) =>
  cause instanceof AppError ? cause.message : "Something went wrong. Try again.";

/** As much of it as can be saved with how far the research is. */
const MOST_KEPT = 60_000;
function keptFor(items: ContextAttachment[]): ContextAttachment[] {
  let room = MOST_KEPT;
  return items.filter((item) => {
    if (item.kind !== "note") return false;
    const size = JSON.stringify(item).length;
    if (size > room) return false;
    room -= size;
    return true;
  });
}

/** Goes on to the build that was asked for together with the research, once. */
async function buildNext(id: string): Promise<void> {
  const item = itemOf(id);
  const next = item.detail.next && structuredClone(unwrap(item.detail.next));
  if (!next || next.startedId) return;
  try {
    const report = await reportOf(item);
    if (!report) throw new AppError("not_found", "What was written is not there any more.");
    const { startBuild } = await import("./build");
    const { text, workspaceId, who, helpers, items } = next;
    const startedId = await startBuild({
      ...{
        from: item.fromThreadId,
        workspaceId,
        text,
        original: next.original,
        title: next.title,
        topic: "",
        who,
        helpers,
      },
      items: [report, ...items],
    });
    update(id, (detail) => {
      if (detail.next) detail.next.startedId = startedId;
    });
  } catch (cause) {
    update(id, (detail) => {
      detail.problem = `The build did not start. ${problemOf(cause)}`;
    });
    const { wayTo } = await import("./service");
    const action = wayTo(cause, next.who.provider);
    if (action) showToast(problemOf(cause), { error: true, action });
  }
}

/** The page it wrote, with its sources, to go along with something else. */
export async function reportOf(item: Handoff): Promise<ContextAttachment | null> {
  const { workspaceId, detail } = item;
  const notes = await call("note_list", { workspaceId, notebookId: null });
  const report = notes.find((n) => n.id === detail.noteId);
  return report ? noteToAttachment(report) : null;
}

const going = new Set<string>();
async function carryOn(id: string): Promise<void> {
  if (going.has(id)) return;
  going.add(id);
  try {
    if (check(id).detail.step === "plan") await plan(id);
    if (check(id).detail.step === "search") await search(id);
    if (check(id).detail.step === "read") await read(id);
    if (check(id).detail.step === "write") await write(id);
    update(id, (_, item) => {
      item.state = "done";
    });
    given.delete(id);
    covered.delete(id);
    await buildNext(id);
  } catch (cause) {
    if (cause instanceof Stopped || handoffOf(id)?.state !== "working") return;
    if (!(cause instanceof AppError)) console.error(cause);
    update(id, (detail, item) => {
      item.state = "failed";
      detail.problem = problemOf(cause);
    });
  } finally {
    going.delete(id);
  }
}

export function stopInquiry(id: string): void {
  if (!isMain()) return void askMain("stopInquiry", id).catch(() => {});
  const item = handoffOf(id);
  if (item?.state !== "working") return;
  const { runId, step } = item.detail;
  update(id, (detail, h) => {
    h.state = "stopped";
    for (const p of detail.pages) if (p.state === "reading") p.state = "waiting";
  });
  if (runId && (step === "plan" || step === "write")) {
    void call("agent_cancel", { runId }).catch(() => {});
  }
}

/** Goes on from where it stopped. What it has read already is not read again. */
export async function resumeInquiry(id: string): Promise<void> {
  // It goes on for long, so nothing here waits for it.
  if (!isMain()) return void askMain("resumeInquiry", id).catch(() => {});
  const item = handoffOf(id);
  if (!item || item.state === "working" || going.has(id)) return;
  update(id, (detail, h) => {
    h.state = "working";
    detail.problem = null;
    for (const p of detail.pages) if (p.state === "reading") p.state = "waiting";
  });
  await carryOn(id);
}

/** Another round in the same research, for what is still open. */
export async function lookFurther(before: Handoff): Promise<void> {
  const { workspaceId, researchId, detail } = before;
  const research = (await call("research_list", { workspaceId })).find((r) => r.id === researchId);
  if (!research) throw new AppError("not_found", "This research was deleted.");
  const notes = await call("note_list", { workspaceId, notebookId: research.notebookId });
  const report = notes.find((n) => n.id === detail.noteId);
  await startInquiry({
    ...{ from: null, workspaceId, text: "Look further into what is still open", topic: "" },
    items: report ? [noteToAttachment(report)] : [],
    ...{ who: structuredClone(unwrap(detail.who)), into: research },
  });
}

/* The four steps ------------------------------------------------------- */

/** Only a build may work without a conversation here. */
const talkOf = ({ threadId }: Handoff): string => {
  if (!threadId) throw new Stopped();
  return threadId;
};
const runsOf = async (item: Handoff): Promise<AgentRun[]> =>
  (await call("thread_open", { workspaceId: item.workspaceId, threadId: talkOf(item) })).runs;

/** Asks in the conversation of the research and waits for the whole reply. */
async function ask(
  id: string,
  text: string,
  prompt: string,
  attachments: ContextAttachment[],
): Promise<AgentRun> {
  const item = check(id);
  const { workspaceId } = item;
  const threadId = talkOf(item);
  const next = nextTurn([], { ...emptyDraft(), text: prompt, attachments });
  if (next.problem) throw new AppError("invalid", next.problem);
  const runId = await call("ask_start", {
    ...{ threadId, ...unwrap(item.detail.who), text, prompt: next.prompt },
    ...{ context: structuredClone(next.context), earlier: [], target: null },
  });
  update(id, (detail) => {
    detail.runId = runId;
  });
  if (itemOf(id).state !== "working") void call("agent_cancel", { runId }).catch(() => {});
  const run = await ended({ workspaceId, threadId }, runId);
  check(id);
  if (run.state === "cancelled") {
    // Stopped in its own conversation, which means the whole of it.
    update(id, (_, h) => {
      h.state = "stopped";
    });
    throw new Stopped();
  }
  if (run.state !== "done") {
    throw new AppError("failed", run.message ?? "The reply stopped before it was finished.");
  }
  return run;
}

/** Labels never change their meaning within a conversation. */
function relabel(items: ContextAttachment[], runs: AgentRun[]): ContextAttachment[] {
  const used = runs.flatMap((r) => r.context.filter(isSource).map((c) => Number(c.label.slice(1))));
  let highest = Math.max(0, ...used.filter(Number.isFinite));
  return items.map((item) => {
    if (!isSource(item)) return item;
    highest += 1;
    return { ...item, label: `S${highest}` };
  });
}

const bookFor = async ({ workspaceId, researchId }: Handoff) => {
  const research = (await call("research_list", { workspaceId })).find((r) => r.id === researchId);
  return research && bookOf(research).catch(() => undefined);
};

async function plan(id: string): Promise<void> {
  const item = check(id);
  const runs = await runsOf(item);
  // After a restart, what came along is in the message that was sent then.
  const items = given.get(id) ?? runs.find((r) => r.id === item.detail.runId)?.context ?? [];
  const before = await bookFor(item);
  const attached = relabel(structuredClone(items), runs);
  const run = await ask(
    id,
    item.text,
    planPrompt(
      item.text,
      runs.length > 0,
      labeled(attached, item.detail.about ?? pageMeant(item.text, items)),
    ),
    attached,
  );
  const made = readPlan(replyText(run));
  const pages = item.detail.pages.length > 0;
  if (!made.searches.length && !pages) {
    throw new AppError(
      "unclear",
      made.said.endsWith("?")
        ? made.said
        : "It is not clear what to search for. Say what you want to know, and start it again.",
    );
  }
  const { researchId, workspaceId, threadId } = item;
  if (!researchId) throw new Stopped();
  const title = await nameResearch(
    // A conversation that was there before keeps the name it is known by.
    { workspaceId, researchId, threadId: runs.length ? null : threadId },
    {
      title: item.detail.briefTitle ?? made.title,
      question: made.said.slice(0, 2_000),
      ...made.look,
    },
    { text: item.text, title: item.detail.briefTitle },
    covered.has(id) ? undefined : before,
  );
  if (title === null) throw new Stopped();
  update(id, (detail) => {
    detail.title = title;
    detail.searches = made.searches.map((words) => ({ words, found: null }));
    detail.step = "search";
  });
}

/** Works through a list, a few at a time. */
async function each<T>(list: T[], atOnce: number, work: (item: T, at: number) => Promise<void>) {
  let next = 0;
  const lane = async () => {
    while (next < list.length) {
      const at = next;
      next += 1;
      await work(list[at] as T, at);
    }
  };
  await Promise.all(Array.from({ length: atOnce }, lane));
}

export const isLocal = (url: string) => /^https?:\/\/(?:localhost|127\.0\.0\.1)[:/]/i.test(url);
const engineUrl = () => settings()?.searchUrl ?? "https://duckduckgo.com/?q=%s";
const engineName = (url: string) =>
  allEngines(settings()?.search ?? SEARCH).find((e) => e.url === url)?.name ??
  siteName(url.replace("%s", ""));

async function search(id: string): Promise<void> {
  const item = check(id);
  const engine = engineUrl();
  const engines = isLocal(engine) ? [engine] : [...new Set([engine, ...OTHER_ENGINES])];
  const results: { url: string; title: string }[][] = [];
  const used = new Set<string>();
  let unasked = 0;
  await each(
    item.detail.searches.map((s) => s.words),
    SEARCH_AT_ONCE,
    async (words, at) => {
      let found: { url: string; title: string }[] = [];
      let answered = false;
      for (const url of engines) {
        check(id);
        try {
          found = await call("lookup_search", { address: searchWith(url, words) });
          answered = true;
        } catch (cause) {
          console.error(cause);
        }
        if (!found.length) continue;
        used.add(engineName(url));
        break;
      }
      results[at] = found;
      if (!answered) unasked += 1;
      update(id, (detail) => {
        const mine = detail.searches[at];
        if (mine) mine.found = found.length;
      });
    },
  );
  const { researchId, workspaceId } = check(id);
  // A report from the pages at hand would look like one from the web.
  if (unasked && unasked === item.detail.searches.length) {
    throw new AppError(
      "offline",
      "The search engine could not be reached. Check your connection, then try again.",
    );
  }
  const known = await call("research_source_list", { workspaceId, researchId });
  const pages = choosePages(
    results,
    [...known.flatMap((s) => s.url ?? []), ...item.detail.pages.map((p) => p.url)],
    MOST_TRIED - item.detail.pages.length,
  );
  if (!pages.length && !item.detail.pages.length && !known.some((s) => s.characters > 0)) {
    throw new AppError(
      "empty",
      "The searches found nothing. Say it in other words, and start it again.",
    );
  }
  update(id, (detail) => {
    detail.pages.push(...pages);
    detail.engine = [...used].join(" and ") || null;
    detail.step = "read";
  });
}

const WHY: Record<string, string> = {
  not_allowed: "is on a site you told Nagi not to read",
  person_check: "asks whether you are a person",
  warning_page: "was flagged as unsafe",
  pdf_scanned: "is a scan without text",
  pdf_locked: "is a PDF with a password",
  pdf_large: "is too large",
};

async function read(id: string): Promise<void> {
  const item = check(id);
  const engine = engineUrl();
  const research = { id: item.researchId, workspaceId: item.workspaceId } as Research;
  const set = (url: string, change: Partial<FoundPage>) =>
    update(id, (detail) => {
      const page = detail.pages.find((p) => p.url === url);
      if (page) Object.assign(page, change);
    });
  const kept = () => itemOf(id).detail.pages.filter((p) => p.state === "kept").length;
  let under = 0;
  const todo = item.detail.pages.filter((p) => p.state === "waiting").map((p) => p.url);
  await each(todo, READ_AT_ONCE, async (url) => {
    check(id);
    if (kept() + under >= ENOUGH) return;
    under += 1;
    set(url, { state: "reading" });
    try {
      const capture = await call("lookup_read", { address: url, engine });
      check(id);
      if (capture.characters < LEAST_TEXT) {
        return set(url, { state: "failed", why: "has hardly any text" });
      }
      const { source } = await add(research, fromCapture(capture));
      set(url, { state: "kept", title: source.title, sourceId: source.id });
    } catch (cause) {
      if (cause instanceof Stopped) throw cause;
      const code = cause instanceof AppError ? cause.code : "";
      set(url, { state: "failed", why: WHY[code] ?? "could not be read" });
    } finally {
      under -= 1;
    }
  });
  update(id, (detail) => {
    detail.pages = detail.pages.filter((p) => p.state !== "waiting");
    detail.step = "write";
  });
}

async function write(id: string): Promise<void> {
  const item = check(id);
  const { workspaceId, researchId } = item;
  if (!researchId) throw new Stopped();
  const mine = new Set(item.detail.pages.flatMap((p) => p.sourceId ?? []));
  const all = await call("research_source_list", { workspaceId, researchId });
  // What this round found comes first, in case there is no room for everything.
  const first = (s: ResearchSource) => (mine.has(s.id) ? 0 : 1);
  const full = all.filter((s) => s.characters > 0).sort((a, b) => first(a) - first(b));
  if (!full.length) {
    // A retry needs to read the failed pages before it can write anything.
    update(id, (detail) => {
      detail.step = "read";
      for (const page of detail.pages) {
        if (page.state !== "failed") continue;
        page.state = "waiting";
        page.why = null;
      }
    });
    throw new AppError(
      "empty",
      "None of the pages it found could be read. Try again, or say it in other words.",
    );
  }
  const captures = await Promise.all(
    full.map(async (s) =>
      captureOf(s, await call("research_source_text", { workspaceId, id: s.id, opened: false })),
    ),
  );
  const { fitted: going } = fitTexts(captures, true);
  const attached = going.map(
    (c): ContextAttachment => ({
      ...{ kind: c.scope, id: c.id, title: c.source.title, label: "S1", source: c.source },
      ...{ tabId: "", blocks: c.blocks, omitted: c.omitted },
    }),
  );
  const runs = await runsOf(item);
  const { title } = item.detail;
  const goingAlong = relabel(attached, runs);
  const found = new Set(item.detail.pages.flatMap((p) => p.sourceId ?? []));
  // One begun before pages were kept with it still has its first source.
  const original = all.find((s) => /^https?:/i.test(s.url ?? "") && !found.has(s.id));
  const begun = unclearThis(item.text) && original?.url;
  const about: PageAbout | null = labeled(
    goingAlong,
    item.detail.about ?? (begun ? { title: original.title, url: begun } : null),
  );
  const run = await ask(id, REPORT_TEXT, reportPrompt(item.text, about), goingAlong);
  const notebook = await call("research_notebook", { workspaceId, id: researchId });
  const { body, sources } = toNote(replyText(run), run.context);
  const before = runs.some((r) => isReport(r.text) && r.state === "done");
  const page = await createPage({
    ...{ workspaceId, notebookId: notebook.id, title: before ? `${title}, further` : title },
    ...fitted(body, sources, []),
  });
  update(id, (detail) => {
    detail.noteId = page.id;
  });
  await save(id).catch(() => {});
  if (loaded() === researchId) await loadSources(researchId).catch(() => {});
}
