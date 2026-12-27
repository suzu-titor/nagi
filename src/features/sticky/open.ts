/** The one note that is out in this window: which it is, and how it comes and goes. */
import { createSignal } from "solid-js";
import { saveSession, session, setSession } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { ownWindow, tabsOnly } from "../../lib/windows";
import { modalOpen } from "../../ui";
import { passageToMarkdown } from "../notebook/keep-selection";
import { openPage } from "../notebook/pages";
import { focusedTabId, showNotebook, showPanel } from "../shell/view";
import { NOTES } from "./notes-place";
import { pageSource, sourcesHere } from "./origin";
import { loadStickies, openSheet, removeSticky, type Sheet, stickies, stickyOf } from "./state";

const [sheet, setSheet] = createSignal<Sheet | null>(null);
/** Counts the times the caret was asked for. */
const [wanted, setWanted] = createSignal(0);

export { sheet, wanted };

const askCaret = (): void => {
  setWanted((n) => n + 1);
};

/** Each kind of window remembers its own note. Tabs that were pulled out share one memory. */
const key = (what: string) =>
  `nagi.sticky.${what}.${ownWindow()?.mode ?? (tabsOnly() ? "tabs" : "main")}`;
export function remembered(what: string): string | null {
  try {
    return localStorage.getItem(key(what));
  } catch {
    return null;
  }
}
export function remember(what: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key(what));
    else localStorage.setItem(key(what), value);
  } catch {
    // Only its place is forgotten.
  }
}

/** The page that gets the keyboard back when the note is put away. */
let page: string | null = null;
/** Put away before its first words were kept. It is what comes back then. */
let early: Sheet | null = null;

function show(next: Sheet): void {
  const last = sheet();
  setSheet(next);
  remember("out", "yes");
  askCaret();
  const left = last?.id();
  if (left && left !== next.id() && !last?.text().trim()) void removeSticky(left);
}

/** The note that was out last, or the newest. Null when there is none yet. */
export const lastNote = (): string | null =>
  stickyOf(remembered("last"))?.id ?? stickies[0]?.id ?? null;

export async function openNote(from: { fromPage?: boolean; id?: string } = {}): Promise<void> {
  page = from.fromPage ? focusedTabId() : null;
  if (from.id === undefined && sheet()) return askCaret();
  const again = early;
  early = null;
  if (from.id === undefined && again && (!again.id() || stickyOf(again.id()))) {
    show(again);
    return;
  }
  await loadStickies();
  const id = from.id ?? lastNote();
  if (id && sheet()?.id() === id) return askCaret();
  show(openSheet(id ? { id } : { sources: sourcesHere() }));
}

export function newNote(): void {
  const now = sheet();
  // An empty one is as good as new.
  if (now && !now.id() && !now.text().trim()) {
    askCaret();
    return;
  }
  show(openSheet({ sources: sourcesHere() }));
  void loadStickies();
}

export function putAway(): void {
  const now = sheet();
  if (!now) return;
  const id = now.id();
  if (id && !now.text().trim()) void removeSticky(id);
  else if (id) remember("last", id);
  early = !id && now.text().trim() ? now : null;
  setSheet(null);
  remember("out", null);
  const back = page;
  page = null;
  if (back) void call("browser_focus", { id: back }).catch(() => {});
}

/** From the keyboard: brings it out, goes to it, and puts it away from inside it. */
export function toggleNote(fromPage = false): void {
  // Settings or a dialog would lie over it.
  if (modalOpen()) return;
  if (!sheet()) void openNote({ fromPage });
  else if (!fromPage && document.activeElement?.closest(".sn-note")) putAway();
  else {
    if (fromPage) page = focusedTabId();
    askCaret();
  }
}

/** Out when Nagi was closed, it is out again. The keyboard stays where it is. */
export async function bringBack(): Promise<void> {
  if (tabsOnly() || remembered("out") !== "yes" || sheet()) return;
  await loadStickies();
  const id = lastNote();
  if (id && !sheet()) setSheet(openSheet({ id }));
}

/** The next older (1) or newer (-1) note. */
export function neighbour(by: 1 | -1): string | null {
  const id = sheet()?.id() ?? null;
  const at = stickies.findIndex((s) => s.id === id);
  if (at < 0) return by === 1 ? (stickies[0]?.id ?? null) : null;
  return stickies[at + by]?.id ?? null;
}

/** Selected words of a page go under the note that is out, or begin a new one. */
export function addPassage(text: string, tabId: string): void {
  const source = pageSource(tabId, [...text.trim()].slice(0, 2_000).join(""));
  const quote = passageToMarkdown(text.trim());
  page = null;
  const now = sheet();
  if (now) {
    now.add(quote, source);
    askCaret();
    return;
  }
  const next = openSheet({ sources: [] });
  const title = source?.title.replace(/\s+/g, " ").trim();
  next.add(title ? `${title}\n${quote}` : quote, source);
  show(next);
  void loadStickies();
}

/** The wall, in place of the library. In Research it has the whole sheet. */
export function openWall(whole = session.layout === "research"): void {
  if (!whole) {
    showNotebook({ notebookId: null, noteId: NOTES });
    return;
  }
  openPage(null, NOTES);
  setSession("notebookFull", true);
  showPanel("notebook");
  saveSession();
}
