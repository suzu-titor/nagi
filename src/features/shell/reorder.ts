import type { Tab } from "../../lib/contracts";

type Item = Pick<Tab, "id" | "pinned" | "position">;

/** Pinned tabs first, then by saved position. */
export function sortTabs<T extends Item>(tabs: readonly T[]): T[] {
  return [...tabs].sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.position - b.position);
}

/** Where a tab lands after moving `by` places, staying inside its pinned or unpinned group. */
export function targetIndex(sorted: readonly Item[], id: string, by: number): number {
  const from = sorted.findIndex((t) => t.id === id);
  const item = sorted[from];
  if (!item) return -1;
  const pinned = sorted.filter((t) => t.pinned).length;
  const [first, last] = item.pinned ? [0, pinned - 1] : [pinned, sorted.length - 1];
  return Math.min(last, Math.max(first, from + by));
}

/** Tab ids in their new order, or null when nothing moves. */
export function moveTab(sorted: readonly Item[], id: string, by: number): string[] | null {
  const from = sorted.findIndex((t) => t.id === id);
  const to = targetIndex(sorted, id, by);
  if (to < 0 || to === from) return null;
  const ids = sorted.map((t) => t.id);
  ids.splice(to, 0, ...ids.splice(from, 1));
  return ids;
}

/** The tab `by` places along, wrapping at the ends. */
export function neighbour(sorted: readonly Item[], id: string | null, by: number): string | null {
  if (sorted.length === 0) return null;
  const at = Math.max(
    0,
    sorted.findIndex((t) => t.id === id),
  );
  return sorted[(at + by + sorted.length) % sorted.length]?.id ?? null;
}
