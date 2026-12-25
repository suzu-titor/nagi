import { runtime, session, tabs, workspace } from "../../lib/app-state";
import type { PageCapture } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { MAX_ATTACHMENTS } from "../notebook/limits";
import { tabTitle } from "../shell/tab-title";
import { openTab } from "./reveal";
import {
  addCapture,
  currentPlace,
  draft,
  focusComposer,
  focusSend,
  type NoticeAction,
  patchDraft,
  setNotice,
} from "./state";
import { contextKey, contextText, isSource, MAX_HISTORY_CHARS, MAX_TURN_CHARS } from "./turn";
import { firstLine } from "./words";

type Scope = PageCapture["scope"];
export type PageQuestion = "ask" | "explain" | "summarize";
/**
 * "left": the person went to another conversation or project before the page
 * was read, so nothing was added anywhere.
 */
export type ReadResult = "added" | "failed" | "left";

/** The words a command types. Whoever sends them has seen them, and can change them. */
export const REQUEST = {
  page: "Summarize this page",
  passage: "Summarize this passage",
  explain: "Explain this passage",
  compare:
    "Compare these pages: where they agree, where they differ, and what only one of them says",
} as const;
const REQUESTS: ReadonlySet<string> = new Set(Object.values(REQUEST));

/** Less than this is a word that happens to be selected, not something to summarize. */
const WORTH_SUMMARIZING = 200;
/** A page with frames and less text than this probably has its text in a frame. */
const NEARLY_EMPTY = 600;
/** What the id in front of each passage adds. */
const ID_CHARS = 14;
/** Room for the question and for what Nagi writes around the pages. */
const SPARE_CHARS = 10_000;

/* Words ---------------------------------------------------------------- */

const quoted = (text: string) => `“${firstLine(text, 60)}”`;
const titleOf = (tabId: string) => {
  const tab = tabs.find((t) => t.id === tabId);
  return tab ? quoted(tabTitle(tab)) : "That page";
};
const subject = (tabId: string) =>
  tabId === session.activeTabId && !session.splitTabId ? "This page" : titleOf(tabId);

function isPdf(tabId: string): boolean {
  const url = runtime[tabId]?.url ?? tabs.find((t) => t.id === tabId)?.url ?? "";
  try {
    return /\.pdf$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

interface Problem {
  /** Follows the page's name: "is a PDF". */
  why: string;
  /** What that means for the person, or what to do. */
  so: string;
  paste?: boolean;
  /** The tab has to be opened before it can be read. */
  opens?: boolean;
}

/** Says why a page could not be read. The core's codes are the same for quite different things. */
function problemWith(tabId: string, cause: unknown): Problem {
  const code = cause instanceof AppError ? cause.code : "";
  const page = runtime[tabId];
  const paste = "Copy the part you need and paste it here.";
  if (code === "page_changed") {
    return { why: "changed while Nagi was reading it", so: "Nothing was added." };
  }
  if (page?.error) return { why: "did not load", so: "Reload it, then try again." };
  if (page?.loading) return { why: "is still loading", so: "Try again in a moment." };
  if (code === "unreadable") {
    return isPdf(tabId)
      ? { why: "is a PDF, which Nagi can't read", so: paste, paste: true }
      : { why: "has no text that Nagi can read", so: paste, paste: true };
  }
  if (code === "unavailable" && !page?.live) {
    return { why: "is not loaded", so: "Open the tab, then try again.", opens: true };
  }
  return { why: "could not be read", so: "Try again, or paste the text.", paste: true };
}

/** At most two ways on: opening the tab, trying again, or pasting. */
/** Opening a tab only starts loading it, so reading it is still a step of its own. */
async function wake(tabId: string, retry: NoticeAction): Promise<void> {
  await openTab(tabId);
  setNotice(`${titleOf(tabId)} is open. Try again once it has loaded.`, false, [retry]);
  focusComposer();
}
function waysOn(tabId: string, problem: Problem, again: () => void): NoticeAction[] {
  const retry = { label: "Try again", run: again };
  return problem.opens
    ? [{ label: "Open the tab", run: () => void wake(tabId, retry) }, retry]
    : isPdf(tabId) && problem.paste
      ? []
      : [retry];
}

/** Where a reading stopped: its last heading, or else its last words. */
function reach({ blocks }: PageCapture): string {
  const last = blocks.findLast((b) => b.kind === "heading") ?? blocks.at(-1);
  return quoted(last?.text ?? "");
}

/* Reading -------------------------------------------------------------- */

class Left extends Error {}

/** Reads for the conversation that is open now, and refuses to hand anything to another one. */
function reader() {
  const from = workspace();
  const here = currentPlace();
  const stay = () => {
    if (!from || workspace()?.id !== from.id || currentPlace() !== here) throw new Left();
  };
  return {
    from,
    async take(tabId: string, scope: Scope): Promise<PageCapture | null> {
      stay();
      try {
        return await call("browser_read", { workspaceId: from?.id ?? "", id: tabId, scope });
      } finally {
        stay();
      }
    },
  };
}
type Reader = ReturnType<typeof reader>;

/** Does one reading, and says why in the conversation when nothing came of it. */
async function reading(
  work: (read: Reader) => Promise<ReadResult>,
  failed: (cause: unknown) => void,
): Promise<ReadResult> {
  const read = reader();
  if (!read.from) return "failed";
  setNotice(null);
  try {
    const result = await work(read);
    if (result === "failed") focusComposer();
    return result;
  } catch (cause) {
    if (!(cause instanceof Left)) {
      failed(cause);
      focusComposer();
      return "failed";
    }
    setNotice(
      workspace()?.id === read.from.id
        ? "You opened another conversation while Nagi was reading the page, so it was not added. Add it here if you need it."
        : `You left ${read.from.name} while Nagi was reading the page, so it was not added. Go back there to add it.`,
    );
    return "left";
  }
}

const tellProblem = (tabId: string, again: () => void) => (cause: unknown) => {
  const problem = problemWith(tabId, cause);
  setNotice(
    `${subject(tabId)} ${problem.why}. ${problem.so}`,
    problem.paste,
    waysOn(tabId, problem, again),
  );
};

/** Says what is missing from something that was added, when it is likely to matter. */
function tellMissing(tabId: string, capture: PageCapture): boolean {
  const { truncated, frames } = capture.omitted;
  if (truncated) {
    setNotice(
      `${capture.scope === "page" ? "This page" : "The selected text"} is too long to read in full. Nagi read it as far as ${reach(capture)}. Select a later part to add that too.`,
      false,
      [{ label: "Add the selected text", run: () => void readPage(tabId, "selection") }],
    );
    return true;
  }
  if (capture.scope === "page" && frames > 0 && capture.characters < NEARLY_EMPTY) {
    setNotice(
      "Nagi found little text here. The rest may be in an embedded frame, which it can't read. Copy the part you need and paste it here.",
      true,
    );
    return true;
  }
  return false;
}

/** Adds a page or the selected text to the message, because the person asked to. */
export async function readPage(tabId: string, scope: Scope): Promise<boolean> {
  const again = () => void readPage(tabId, scope);
  const result = await reading(
    async (read) => {
      const capture = await read.take(tabId, scope);
      if (!capture) {
        tellNothingSelected(again, () => void readPage(tabId, "page"));
        return "failed";
      }
      if (!addCapture(capture)) return "failed";
      tellMissing(tabId, capture);
      focusComposer();
      return "added";
    },
    tellProblem(tabId, again),
  );
  return result === "added";
}

const tellNothingSelected = (again: () => void, whole: () => void) =>
  setNotice(
    "Nothing is selected on the page. Select a passage first, or use the whole page.",
    false,
    [
      { label: "Try again", run: again },
      { label: "Use the whole page", run: whole },
    ],
  );

/* Questions about pages ------------------------------------------------- */

/** What commands added to messages, so that the next command can take its place. */
const placed = new Set<string>();

/** What the person wrote themselves. */
const ownWords = () =>
  draft()
    .text.split("\n")
    .filter((line) => !REQUESTS.has(line.trim()))
    .join("\n")
    .trim();

/** Takes out what an earlier command prepared, unless the person has built on it since. */
function clearPlaced(urls: string[]): void {
  const building = ownWords() !== "";
  const stale = draft().attachments.filter(
    (a) => placed.has(contextKey(a)) && isSource(a) && (!building || urls.includes(a.source.url)),
  );
  if (stale.length) {
    patchDraft({ attachments: draft().attachments.filter((a) => !stale.includes(a)) });
  }
}

/** Adds what was read and types the request. False when there is no room for it. */
function prepare(captures: PageCapture[], request: string): boolean {
  clearPlaced(captures.map((c) => c.source.url));
  for (const capture of captures) {
    if (!addCapture(capture)) return false;
    placed.add(`${capture.scope}:${capture.id}`);
  }
  // A question about a page goes the way that has no tools, also from Build.
  patchDraft({ mode: "ask", text: [ownWords(), request].filter(Boolean).join("\n") });
  return true;
}

/**
 * Prepares a question about one tab and sends nothing. Uses the selected text
 * when there is some, and otherwise the page, except that explaining needs a
 * selection. `whole` skips the selection.
 */
export async function askAbout(
  tabId: string,
  what: PageQuestion,
  whole = false,
): Promise<ReadResult> {
  const again = () => void askAbout(tabId, what, whole);
  const wholePage = () =>
    void (what === "explain" ? readPage(tabId, "page") : askAbout(tabId, what, true));
  return reading(
    async (read) => {
      const selected = whole ? null : await read.take(tabId, "selection");
      if (!selected && what === "explain") {
        tellNothingSelected(again, wholePage);
        return "failed";
      }
      const enough = what !== "summarize" || (selected?.characters ?? 0) >= WORTH_SUMMARIZING;
      const capture = selected && enough ? selected : await read.take(tabId, "page");
      if (!capture) return "failed";
      const passage = capture.scope === "selection";
      const request = { ask: "", explain: REQUEST.explain, summarize: REQUEST.page }[what];
      const words = what === "summarize" && passage ? REQUEST.passage : request;
      if (!prepare([capture], words)) return "failed";
      if (!tellMissing(tabId, capture) && passage && what !== "explain") {
        setNotice("Only the selected text goes along.", false, [
          { label: "Use the whole page", run: wholePage },
        ]);
      }
      if (what === "ask") focusComposer();
      else focusSend();
      return "added";
    },
    tellProblem(tabId, again),
  );
}

/** Keeps the start of a page that would not leave room for the others. */
function shorten(capture: PageCapture, most: number): PageCapture {
  let room = most;
  const cut = capture.blocks.findIndex((b) => {
    room -= b.text.length + ID_CHARS;
    return room < 0;
  });
  if (cut < 0) return capture;
  const blocks = capture.blocks.slice(0, Math.max(1, cut));
  return {
    ...capture,
    blocks,
    characters: blocks.reduce((n, b) => n + b.text.length, 0),
    omitted: { ...capture.omitted, truncated: true },
  };
}

const list = (words: string[]) =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/**
 * Prepares a comparison of several tabs and sends nothing. Every page gets a
 * label of its own. Tabs that could not be read are named, never left out quietly.
 */
export async function comparePages(tabIds: string[]): Promise<ReadResult> {
  const again = () => void comparePages(tabIds);
  return reading(
    async (read) => {
      const missed: { tabId: string; problem: Problem }[] = [];
      const taken = await Promise.all(
        tabIds.map(async (tabId) => {
          try {
            const capture = await read.take(tabId, "page");
            return capture ? [capture] : [];
          } catch (cause) {
            if (cause instanceof Left) throw cause;
            missed.push({ tabId, problem: problemWith(tabId, cause) });
            return [];
          }
        }),
      );
      // One address open in two tabs is still one page.
      const pages = [...new Map(taken.flat().map((c) => [c.source.url, c])).values()];
      missed.sort((a, b) => tabIds.indexOf(a.tabId) - tabIds.indexOf(b.tabId));
      const reasons = missed.map((m) => `${titleOf(m.tabId)} ${m.problem.why}`);
      const first = missed.find((m) => m.problem.opens) ?? missed[0];
      const ways = first ? waysOn(first.tabId, first.problem, again) : [];
      if (pages.length < 2) {
        const why = reasons.length ? `${list(reasons)}.` : "These tabs show the same page.";
        setNotice(`Comparing needs two pages. ${why}`, false, ways);
        return "failed";
      }

      const share = (MAX_TURN_CHARS - MAX_HISTORY_CHARS - SPARE_CHARS) / pages.length;
      const fitted = pages.map((page) => shorten(page, share));
      if (!prepare(fitted, REQUEST.compare)) return "failed";
      const long = fitted.filter((p) => p.omitted.truncated).map((p) => quoted(p.source.title));
      const said = [
        missed.length > 0 &&
          `${list(reasons)}, so ${missed.length === 1 ? "it is" : "they are"} not part of this.`,
        long.length > 0 &&
          `Only the first part of ${list(long)} goes along, because there is no room for more.`,
      ].filter((s) => s !== false);
      if (said.length) setNotice(said.join(" "), false, ways);
      focusSend();
      return "added";
    },
    () => setNotice("The tabs could not be read.", false, [{ label: "Try again", run: again }]),
  );
}

/* Texts that were kept earlier ------------------------------------------ */

/**
 * Shortens kept texts so that all of them go into one message. Short ones leave their room
 * to the long ones. `alone` is for a message that carries nothing else.
 */
export function fitCaptures(
  captures: PageCapture[],
  alone = false,
): { fitted: PageCapture[]; room: number } {
  const urls = new Set(captures.map((c) => c.source.url));
  const others = alone
    ? []
    : draft().attachments.filter((a) => !(isSource(a) && urls.has(a.source.url)));
  const taken = others.reduce((n, a) => n + contextText(a).length, alone ? 0 : MAX_HISTORY_CHARS);
  const room = Math.max(0, MAX_ATTACHMENTS - others.length);
  const going = captures.slice(0, room);
  const sizes = going.map((c) => c.blocks.reduce((n, b) => n + b.text.length + ID_CHARS, 0));
  let left = MAX_TURN_CHARS - SPARE_CHARS - taken;
  let waiting = going.length;
  const share = new Map<number, number>();
  for (const [at, size] of [...sizes.entries()].sort((a, b) => a[1] - b[1])) {
    const mine = Math.min(size, Math.floor(left / waiting));
    share.set(at, mine);
    left -= mine;
    waiting -= 1;
  }
  return { fitted: going.map((c, i) => shorten(c, share.get(i) ?? 0)), room };
}

/** Puts kept texts into the message with a request, or without one. False when there is no room. */
export const prepareCaptures = prepare;
