/**
 * Finding words on a page. The page's own browser does the searching and marks the places;
 * this keeps what each tab looks for and how far it has come.
 */
import { createStore } from "solid-js/store";
import { runtime } from "../../lib/app-state";
import { call, on } from "../../lib/ipc";
import { showToast } from "../../ui";
import { pageInSight } from "./on-screen";

export interface Finding {
  text: string;
  matchCase: boolean;
  /** Null until the page has answered. */
  count: number | null;
  at: number;
  problem: string | null;
  /** Counts the times the field was asked for, which gives it the keyboard. */
  asked: number;
}

const [finds, setFinds] = createStore<Record<string, Finding | undefined>>({});
export const finding = (id: string) => finds[id];

/** What was looked for last is offered again, on any page. */
let last = { text: "", matchCase: false };
/** Typing is quicker than a long page can be searched. */
const PAUSE = 90;
const waiting = new Map<string, ReturnType<typeof setTimeout>>();

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

function search(id: string): void {
  clearTimeout(waiting.get(id));
  waiting.delete(id);
  const find = finds[id];
  if (!find) return;
  const { text, matchCase } = find;
  setFinds(id, { count: null, at: 0, problem: null });
  void call("browser_find", { id, text, matchCase }).catch((e) => {
    if (finds[id]?.text === text) setFinds(id, { problem: said(e) });
  });
}

/** Changes what is looked for, and looks once the person has stopped typing. */
export function lookFor(id: string, change: Partial<Pick<Finding, "text" | "matchCase">>): void {
  const find = finds[id];
  if (!find) return;
  setFinds(id, change);
  last = { text: finds[id]?.text ?? "", matchCase: finds[id]?.matchCase ?? false };
  clearTimeout(waiting.get(id));
  waiting.set(
    id,
    setTimeout(() => search(id), PAUSE),
  );
}

/** Opens the field, or goes back to it. Returns false when no page can be seen. */
export function openFind(tab: string | null | undefined): boolean {
  const id = pageInSight(tab);
  if (!id) return false;
  if (runtime[id]?.pdf) {
    void call("browser_focus", { id }).catch(() => {});
    showToast("PDFs have their own search. Press Ctrl+F again to open it.");
    return true;
  }
  const open = finds[id];
  if (open) {
    setFinds(id, "asked", (n) => n + 1);
    return true;
  }
  setFinds(id, { ...last, count: null, at: 0, problem: null, asked: 1 });
  if (last.text) search(id);
  return true;
}

/** To the next place or the one before. Opens the field if nothing is looked for yet. */
export function findStep(tab: string | null | undefined, back: boolean): boolean {
  const id = pageInSight(tab);
  if (!id) return false;
  const find = finds[id];
  if (!find?.text) return openFind(id);
  // The words just typed are searched first, which already goes to a place.
  if (waiting.has(id)) search(id);
  else if (find.count) void call("browser_find_next", { id, back }).catch(() => {});
  return true;
}

/** Ends the search. The place it reached stays selected, and the page has the keyboard again. */
export function closeFind(id: string, giveBack = true): void {
  if (!finds[id]) return;
  clearTimeout(waiting.get(id));
  waiting.delete(id);
  setFinds(id, undefined);
  void call("browser_find_end", { id }).catch(() => {});
  if (giveBack) void call("browser_focus", { id }).catch(() => {});
}

/** The page has loaded: its marks are gone, and on another page so is the search. */
export function pageLoaded(id: string, samePage: boolean): void {
  if (!finds[id]) return;
  if (samePage) search(id);
  else closeFind(id, false);
}

export const attachFind = () =>
  on("browser:find", ({ tabId, count, at }) => {
    // Late news of a search that has ended, or of words that have changed since.
    if (finds[tabId]?.text && !waiting.has(tabId)) setFinds(tabId, { count, at });
  });
