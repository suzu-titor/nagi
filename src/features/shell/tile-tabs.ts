/**
 * Which tab each pinned site was opened in. A site can lead to another address at once, such as
 * a page to sign in, and what stands behind its tile is still that tab.
 */
import { createSignal } from "solid-js";

const KEY = "nagi.tile-tabs";
/** Tabs of other projects are not known here, so the oldest go once there are this many. */
const MOST = 400;

function read(): [string, string][] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(kept)) return [];
    return kept.filter(
      (pair): pair is [string, string] =>
        Array.isArray(pair) && pair.length === 2 && pair.every((id) => typeof id === "string"),
    );
  } catch {
    return [];
  }
}
const [links, setLinks] = createSignal<ReadonlyMap<string, string>>(new Map(read()));
addEventListener("storage", (e) => {
  if (e.key === KEY || e.key === null) setLinks(new Map(read()));
});

/** The pinned site that a tab stands behind, if it was opened from one or became one. */
export const tileOf = (tabId: string) => links().get(tabId);

export function linkTile(tabId: string, siteId: string | null): void {
  // As another window may have left them.
  const next = new Map(read());
  next.delete(tabId);
  if (siteId) next.set(tabId, siteId);
  const kept = [...next].slice(-MOST);
  setLinks(new Map(kept));
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {}
}
