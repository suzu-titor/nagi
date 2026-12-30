import type { Tab } from "../../lib/contracts";

type Item = Pick<Tab, "id" | "pinned" | "position" | "groupId">;

/** Every tab in its order, and the group each is in. */
export interface Arrangement {
  ids: string[];
  groups: (string | null)[];
}

const groupOf = (tab: Item | undefined) => (tab && !tab.pinned && tab.groupId) || null;

/**
 * Pinned tabs first, then by saved position. The tabs of a group stand together, where the
 * first of them is.
 */
export function sortTabs<T extends Item>(tabs: readonly T[]): T[] {
  const start = new Map<string, number>();
  for (const tab of tabs) {
    const group = groupOf(tab);
    if (group) start.set(group, Math.min(start.get(group) ?? tab.position, tab.position));
  }
  const place = (tab: T) => start.get(groupOf(tab) ?? "") ?? tab.position;
  return [...tabs].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || place(a) - place(b) || a.position - b.position,
  );
}

/** Puts `moving` at place `at` among the other tabs, in `group`. Null when nothing changes. */
export function arrange(
  sorted: readonly Item[],
  moving: readonly string[],
  at: number,
  group: string | null,
): Arrangement | null {
  const taken = new Set(moving);
  const rest = sorted.filter((t) => !taken.has(t.id));
  const placed = moving.flatMap((id) => sorted.find((t) => t.id === id) ?? []);
  const next = [
    ...rest.slice(0, at).map((t) => ({ id: t.id, group: groupOf(t) })),
    ...placed.map((t) => ({ id: t.id, group: t.pinned ? null : group })),
    ...rest.slice(at).map((t) => ({ id: t.id, group: groupOf(t) })),
  ];
  const same = next.every((t, i) => t.id === sorted[i]?.id && t.group === groupOf(sorted[i]));
  if (same || !placed.length) return null;
  return { ids: next.map((t) => t.id), groups: next.map((t) => t.group) };
}

/**
 * Moves a tab one step. At the edge of a group a step goes in or out of it, a `folded`
 * group is passed as one, and `hidden` tabs are stepped over.
 */
export function stepTab(
  sorted: readonly Item[],
  id: string,
  by: 1 | -1,
  folded: ReadonlySet<string> = new Set(),
  hidden: ReadonlySet<string> = new Set(),
): Arrangement | null {
  const from = sorted.findIndex((t) => t.id === id);
  const tab = sorted[from];
  if (!tab) return null;
  const own = groupOf(tab);
  let to = from + by;
  while (sorted[to] && sorted[to]?.pinned === tab.pinned && hidden.has(sorted[to]?.id ?? "")) {
    to += by;
  }
  const next = sorted[to];
  // `arrange` counts places without the tab, so staying put is `from`.
  if (!next || next.pinned !== tab.pinned) return own ? arrange(sorted, [id], from, null) : null;
  const other = groupOf(next);
  if (own) return arrange(sorted, [id], other === own ? to : from, other === own ? own : null);
  if (!other) return arrange(sorted, [id], to, null);
  if (!folded.has(other)) return arrange(sorted, [id], from, other);
  const passed = sorted.filter((t) => groupOf(t) === other).length;
  return arrange(sorted, [id], to + by * (passed - 1), null);
}

/** Moves a whole group past the tab or the group beside it. */
export function stepGroup(sorted: readonly Item[], group: string, by: 1 | -1): Arrangement | null {
  const ids = sorted.filter((t) => groupOf(t) === group).map((t) => t.id);
  const from = sorted.findIndex((t) => t.id === ids[0]);
  const next = sorted[by > 0 ? from + ids.length : from - 1];
  if (!ids.length || !next || next.pinned) return null;
  const other = groupOf(next);
  const passed = other ? sorted.filter((t) => groupOf(t) === other).length : 1;
  return arrange(sorted, ids, from + by * passed, group);
}

/** One line of the list: a group's name, or a tab. A folded group hides its tabs. */
export type Line = { group: string } | { tab: string };

export function linesOf(
  sorted: readonly Item[],
  folded: ReadonlySet<string>,
  hidden: ReadonlySet<string> = new Set(),
): Line[] {
  const lines: Line[] = [];
  let last: string | null = null;
  for (const tab of sorted) {
    if (hidden.has(tab.id)) continue;
    const group = groupOf(tab);
    if (group && group !== last) lines.push({ group });
    last = group;
    if (!group || !folded.has(group)) lines.push({ tab: tab.id });
  }
  return lines;
}

/** Where each line begins and how long it is, along the way the list runs. */
export interface Extent {
  start: number;
  size: number;
}

export interface Drop {
  /** How far each line stands from its place while the drag goes on. */
  shifts: number[];
  /** The group the dragged tab would be in. */
  group: string | null;
  result: Arrangement | null;
}

/**
 * Where a line, dragged `by` pixels, would land. A tab goes into a group when it is let go
 * between its lines, and out of it past the end. A group goes between groups, never into one.
 */
export function dropAt(
  sorted: readonly Item[],
  lines: readonly Line[],
  extents: readonly Extent[],
  folded: ReadonlySet<string>,
  dragged: number,
  by: number,
): Drop {
  const nothing = { shifts: lines.map(() => 0), group: null, result: null };
  const line = lines[dragged];
  const own = extents[dragged];
  if (!line || !own) return nothing;
  const byId = new Map(sorted.map((t) => [t.id, t]));
  const lineGroup = (l: Line | undefined): string | null =>
    !l ? null : "group" in l ? l.group : groupOf(byId.get(l.tab));
  const moving =
    "tab" in line ? [line.tab] : sorted.filter((t) => groupOf(t) === line.group).map((t) => t.id);
  // The lines that go along: a tab alone, or a name with the tabs shown under it.
  let last = dragged;
  if ("group" in line) while (lineGroup(lines[last + 1]) === line.group) last += 1;
  const after = extents[last + 1];
  const end = extents[last] as Extent;
  const before = extents[dragged - 1];
  const gap = after
    ? after.start - end.start - end.size
    : before
      ? own.start - before.start - before.size
      : 0;
  const length = end.start + end.size + gap - own.start;
  const rest = lines.flatMap((l, i) => (i >= dragged && i <= last ? [] : [{ line: l, i }]));
  /** Where a line would be if the dragged ones were not there. */
  const packed = (i: number) => (extents[i]?.start ?? 0) - (i > last ? length : 0);
  const place = (k: number) => {
    const at = rest[k];
    if (at) return packed(at.i);
    const before = rest[k - 1];
    return before ? packed(before.i) + (extents[before.i]?.size ?? 0) + gap : own.start;
  };
  const pinned = (l: Line | undefined) => !!l && "tab" in l && !!byId.get(l.tab)?.pinned;
  const isPinned = pinned(line);
  const pins = rest.filter((r) => pinned(r.line)).length;
  const at = own.start + by;
  let slot = -1;
  for (let k = isPinned ? 0 : pins; k <= (isPinned ? pins : rest.length); k += 1) {
    // Between two lines of one group is no place for another group.
    const next = rest[k]?.line;
    if ("group" in line && next && "tab" in next && lineGroup(next)) continue;
    if (slot < 0 || Math.abs(at - place(k)) < Math.abs(at - place(slot))) slot = k;
  }
  if (slot < 0) return nothing;

  let group: string | null = "group" in line ? line.group : null;
  if ("tab" in line && !isPinned) {
    const above = rest[slot - 1]?.line;
    const below = rest[slot]?.line;
    const near = lineGroup(above);
    // Under a folded name nothing is on screen to be between.
    if (near && !folded.has(near)) {
      // A tab stays where it is, in or out, until it is clearly moved.
      const edge = lineGroup(line) === near ? 0.3 : -0.2;
      const within = !!below && "tab" in below && lineGroup(below) === near;
      if (within || at - place(slot) < own.size * edge) group = near;
    }
  }
  // Places among all tabs, including those hidden by tiles or folded groups.
  const sameSlot = slot === dragged;
  const sameGroup = group === lineGroup(line);
  let result: Arrangement | null = null;
  if (!sameSlot || !sameGroup) {
    const taken = new Set(moving);
    const restSorted = sorted.filter((t) => !taken.has(t.id));
    let position = restSorted.length;
    if (sameSlot) {
      position = sorted.findIndex((t) => t.id === moving[0]);
    } else {
      for (let k = slot; k < rest.length; k += 1) {
        const l = rest[k]?.line;
        if (!l) continue;
        const idx =
          "tab" in l
            ? restSorted.findIndex((t) => t.id === l.tab)
            : restSorted.findIndex((t) => groupOf(t) === l.group);
        if (idx >= 0) {
          position = idx;
          break;
        }
      }
    }
    result = arrange(sorted, moving, position, group);
  }
  return {
    group,
    result,
    shifts: lines.map((_, i) => {
      if (i >= dragged && i <= last) return by;
      const k = rest.findIndex((r) => r.i === i);
      return packed(i) + (k >= slot ? length : 0) - (extents[i]?.start ?? 0);
    }),
  };
}

/** The tab `by` places along, wrapping at the ends. */
export function neighbour(
  sorted: readonly Pick<Tab, "id">[],
  id: string | null,
  by: number,
): string | null {
  if (sorted.length === 0) return null;
  const at = Math.max(
    0,
    sorted.findIndex((t) => t.id === id),
  );
  return sorted[(at + by + sorted.length) % sorted.length]?.id ?? null;
}
