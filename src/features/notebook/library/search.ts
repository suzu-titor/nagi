import { createEffect, createSignal, onCleanup } from "solid-js";
import type { Note } from "../../../lib/contracts";
import { AppError, call } from "../../../lib/ipc";
import { flushPages, withLatest } from "../pages";

export interface Found {
  query: string;
  pages: Note[];
}

const WAIT = 150;

const [wanted, lookFor] = createSignal("");

/** Words the library begins with, when it is opened from a search somewhere else. */
export { lookFor };

/** Looks through every page of the project a moment after the typing stops. */
export function createSearch(workspaceId: () => string) {
  const [query, setQuery] = createSignal("");
  createEffect(() => {
    if (!wanted()) return;
    setQuery(wanted());
    lookFor("");
  });
  const [found, setFound] = createSignal<Found | null>(null);
  const [failed, setFailed] = createSignal<string | null>(null);

  createEffect(() => {
    const words = query().trim();
    const project = workspaceId();
    setFailed(null);
    if (!words) {
      setFound(null);
      return;
    }
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        // What was just typed in a page should be found too.
        await flushPages().catch(() => {});
        const pages = await call("note_search", {
          workspaceId: project,
          notebookId: null,
          query: words,
        });
        if (!stale) setFound({ query: words, pages: pages.map(withLatest) });
      } catch (cause) {
        if (stale) return;
        setFound(null);
        setFailed(cause instanceof AppError ? cause.message : "The pages could not be searched.");
      }
    }, WAIT);
    onCleanup(() => {
      stale = true;
      clearTimeout(timer);
    });
  });

  return { query, setQuery, found, failed, searching: () => query().trim() !== "" };
}
