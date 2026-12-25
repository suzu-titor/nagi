import { runtime, tabs, workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";

/**
 * "changed": the page is open, but this text is no longer on it. "unmarked": it is
 * open, but it is a PDF, in which nothing can be marked. "stopped": something newer
 * was asked for, so this one has nothing left to say.
 */
export type RevealResult = "shown" | "changed" | "unmarked" | "failed" | "stopped";
export type RevealProblem = "changed" | "unmarked" | "failed";

interface Passage {
  url: string;
  text: string;
  tabId?: string | null;
}

interface Shown {
  /** Brings a page into view. A null url means the tab is already open. */
  open: (url: string | null, tabId: string | null) => Promise<void>;
  /** The page could not show the passage. The saved one may be out of sight by now. */
  missed: (why: RevealProblem) => void;
}
let shell: Shown = { open: async () => {}, missed: () => {} };
/** The shell says how a page comes into view, and what to do when it can't show a passage. */
export const onRevealPage = (open: Shown["open"], missed: Shown["missed"] = () => {}) => {
  shell = { open, missed };
};

/** Brings a tab into view, which also loads it. */
export const openTab = (tabId: string) => shell.open(null, tabId);

const LOAD_LIMIT = 12_000;
/** Text can arrive well after the page itself, so a loaded page gets this long to show it. */
const SETTLE = 4_000;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Whether an open tab is the page a passage came from. Saved addresses lost
 * their fragment and any secret parameters, so more in the tab's address may
 * still be the same page, but only in the tab that was read.
 */
export function samePage(tabUrl: string, saved: string, wasRead = false): boolean {
  try {
    const [open, kept] = [new URL(tabUrl), new URL(saved)];
    if (open.origin !== kept.origin || open.pathname !== kept.pathname) return false;
    const has = [...open.searchParams].map(String);
    const wants = [...kept.searchParams].map(String);
    return wants.every((p) => has.includes(p)) && (wasRead || has.length === wants.length);
  } catch {
    return false;
  }
}

/** The page's tab, preferring the one it was read in. It may not have loaded yet. */
const tabFor = (url: string, tabId: string | null) =>
  tabs.find((t) => t.id === tabId && samePage(t.url, url, true)) ??
  tabs.find((t) => samePage(t.url, url));

let latest = 0;
/** The page that was last opened for a passage, so a second click does not open it twice. */
let opened: { url: string; at: number } | null = null;

/** Stops looking for a passage. The page stays where it is. */
export function stopReveal(): void {
  latest += 1;
}

async function look(
  { url, text, tabId = null }: Passage,
  workspaceId: string,
  stopped: () => boolean,
): Promise<RevealResult> {
  const find = () => call("browser_reveal", { workspaceId, tabId, url, text });
  let found = await find();
  if (stopped()) return "stopped";
  if (found.status !== "not_open") await shell.open(null, found.tabId);
  else if (opened?.url !== url || Date.now() - opened.at >= LOAD_LIMIT) {
    opened = { url, at: Date.now() };
    // A saved tab that has not been shown since launch is not open yet either.
    const saved = tabFor(url, tabId);
    await shell.open(saved ? null : url, saved?.id ?? null);
  }
  // A page that was open has had its time to fill in. One in a hidden tab can
  // only be searched once it is on screen, but then its answer is final too.
  const patience = found.status === "not_open" ? SETTLE : 0;
  const end = Date.now() + LOAD_LIMIT;
  let settled = 0;
  for (;;) {
    if (stopped()) return "stopped";
    if (found.status === "shown" || found.status === "unmarked") return found.status;
    const page = runtime[found.tabId ?? tabFor(url, tabId)?.id ?? ""];
    if (page?.error) return "failed";
    const loaded = page ? !page.loading : patience === 0;
    if (found.status !== "changed" || !loaded) settled = 0;
    else {
      settled ||= Date.now();
      if (Date.now() - settled >= patience) return "changed";
    }
    if (Date.now() >= end) return found.status === "changed" ? "changed" : "failed";
    await pause(patience ? 400 : 100);
    if (stopped()) return "stopped";
    found = await find();
  }
}

let kept: (passage: Passage) => Promise<RevealResult | null> = async () => null;
/** Research shows a passage in the text it kept, where it has it. Null leaves it to the page. */
export const onRevealKept = (show: typeof kept) => {
  kept = show;
};

/** Goes to a passage: in the text that Research kept, or in its page. */
export async function reveal(passage: Passage): Promise<RevealResult> {
  const shown = await kept(passage).catch(() => null);
  if (shown) stopReveal();
  return shown ?? revealLive(passage);
}

/** Goes to a passage in its page, opening the page again if it was closed. */
export async function revealLive(passage: Passage): Promise<RevealResult> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return "failed";
  latest += 1;
  const mine = latest;
  const stopped = () => mine !== latest || workspace()?.id !== workspaceId;
  let result: RevealResult;
  try {
    result = await look(passage, workspaceId, stopped);
  } catch {
    result = stopped() ? "stopped" : "failed";
  } finally {
    if (mine === latest) opened = null;
  }
  if (result !== "shown" && result !== "stopped") shell.missed(result);
  return result;
}
