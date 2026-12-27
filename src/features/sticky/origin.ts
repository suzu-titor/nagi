/** Where a note was written: the page that is on screen, or the project that is worked on. */
import { runtime, session, tabs, workspaces } from "../../lib/app-state";
import type { Sticky } from "../../lib/commands/sticky";
import type { PageSource } from "../../lib/contracts";
import { sourceId } from "../conversation";
import { focusedTabId } from "../shell/view";
import { isBrowsing } from "../shell/workspaces";

/** A window that keeps nothing. A note written there is kept, but not where. */
export const keepsNothing = (): boolean => "__NAGI_INCOGNITO__" in window;

const web = (url: string) => /^https?:\/\//i.test(url);

/** A page as the source of a note. Null for one that has no web address, or must not be named. */
export function pageSource(tabId: string | null, excerpt: string | null = null): PageSource | null {
  const url = tabId && (runtime[tabId]?.url ?? tabs.find((t) => t.id === tabId)?.url);
  if (!url || !web(url) || keepsNothing()) return null;
  const title = (tabId && runtime[tabId]?.title) || tabs.find((t) => t.id === tabId)?.title || "";
  return { id: sourceId(), url, title, capturedAt: Date.now(), excerpt };
}

/** In Build a note belongs to the project, whatever its browser shows. */
export const sourcesHere = (): PageSource[] => {
  const page = session.layout === "build" ? null : pageSource(focusedTabId());
  return page ? [page] : [];
};

/** The icon of a site, if one of its pages is open. Nothing is fetched for it. */
export function iconOf(url: string): string | null {
  const host = (address: string) => {
    try {
      return new URL(address).host;
    } catch {
      return null;
    }
  };
  const site = host(url);
  const open = Object.values(runtime).find((r) => r?.favicon && host(r.url) === site);
  return open?.favicon ?? null;
}

/** The project a note was written in. Null when that was browsing without one. */
export function projectOf(note: Pick<Sticky, "workspaceId">): string | null {
  const found = workspaces().find((w) => w.id === note.workspaceId);
  return found && !isBrowsing(found) ? found.name : null;
}
