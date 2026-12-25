/** Where widgets sit: 12 columns, no overlap. All of it is plain arithmetic. */
import type { Widget, WidgetKind } from "../../lib/prefs/newtab";

export const COLUMNS = 12;
export const LAST_ROW = 60;
export const TALLEST = 8;

export interface Size {
  w: number;
  h: number;
}

/** The size a widget starts with, and the smallest it still works at. */
export const SIZES: Record<WidgetKind, { start: Size; least: Size }> = {
  clock: { start: { w: 8, h: 2 }, least: { w: 2, h: 1 } },
  search: { start: { w: 6, h: 1 }, least: { w: 3, h: 1 } },
  sites: { start: { w: 8, h: 1 }, least: { w: 2, h: 1 } },
  calendar: { start: { w: 4, h: 3 }, least: { w: 3, h: 3 } },
  weather: { start: { w: 4, h: 2 }, least: { w: 3, h: 2 } },
  notes: { start: { w: 4, h: 2 }, least: { w: 2, h: 2 } },
  tasks: { start: { w: 4, h: 2 }, least: { w: 3, h: 2 } },
  notebooks: { start: { w: 4, h: 2 }, least: { w: 2, h: 2 } },
  projects: { start: { w: 4, h: 2 }, least: { w: 2, h: 2 } },
  agents: { start: { w: 4, h: 2 }, least: { w: 3, h: 2 } },
  bookmarks: { start: { w: 4, h: 2 }, least: { w: 2, h: 2 } },
  timer: { start: { w: 4, h: 2 }, least: { w: 3, h: 2 } },
  closed: { start: { w: 4, h: 2 }, least: { w: 2, h: 2 } },
};

export const overlaps = (a: Widget, b: Widget): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const byPlace = (a: Widget, b: Widget) => a.y - b.y || a.x - b.x;

/** Top to bottom, left to right: the order for one column and for the keyboard. */
export const readingOrder = (widgets: Widget[]): Widget[] => [...widgets].sort(byPlace);

/**
 * Moves whatever is in the way downwards. The widget named `held` stays where it
 * is, and the others give way to it. The order of the list is kept.
 */
export function settle(widgets: Widget[], held?: string): Widget[] {
  const placed: Widget[] = widgets.filter((w) => w.id === held);
  const moved = new Map<string, Widget>(placed.map((w) => [w.id, w]));
  for (const widget of readingOrder(widgets.filter((w) => w.id !== held))) {
    let at = widget;
    for (;;) {
      const inWay = placed.filter((p) => overlaps(at, p));
      if (!inWay.length) break;
      at = { ...at, y: Math.max(...inWay.map((p) => p.y + p.h)) };
    }
    placed.push(at);
    moved.set(at.id, at);
  }
  return widgets.map((w) => moved.get(w.id) ?? w);
}

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, Math.round(value)));

/** The widget at a new place, within the grid, with the rest out of its way. */
export function moveTo(widgets: Widget[], id: string, x: number, y: number): Widget[] {
  return settle(
    widgets.map((w) =>
      w.id === id ? { ...w, x: clamp(x, 0, COLUMNS - w.w), y: clamp(y, 0, LAST_ROW) } : w,
    ),
    id,
  );
}

/** The widget at a new size, never smaller than it works at. */
export function resizeTo(widgets: Widget[], id: string, w: number, h: number): Widget[] {
  return settle(
    widgets.map((widget) => {
      if (widget.id !== id) return widget;
      const { least } = SIZES[widget.kind];
      const width = clamp(w, least.w, COLUMNS - widget.x);
      return { ...widget, w: width, h: clamp(h, least.h, TALLEST) };
    }),
    id,
  );
}

/** The first gap that takes this size, looking in the middle columns first. */
export function freeSpot(widgets: Widget[], size: Size): { x: number; y: number } {
  const middle = Math.floor((COLUMNS - size.w) / 2);
  const columns = Array.from({ length: COLUMNS - size.w + 1 }, (_, x) => x).sort(
    (a, b) => Math.abs(a - middle) - Math.abs(b - middle),
  );
  for (let y = 0; y <= LAST_ROW; y += 1) {
    for (const x of columns) {
      const probe = { x, y, ...size } as Widget;
      if (!widgets.some((w) => overlaps(probe, w))) return { x, y };
    }
  }
  return { x: 0, y: LAST_ROW };
}

/**
 * The page with one more widget. It joins the last row of widgets of its own size, and that
 * row stays centred under the clock, as long as it was: a row the person arranged is left alone.
 */
export function join(widgets: Widget[], added: Widget): Widget[] {
  const alike = widgets.filter((w) => w.w === added.w && w.h === added.h);
  const y = Math.max(...alike.map((w) => w.y));
  const row = readingOrder(alike.filter((w) => w.y === y));
  const start = (count: number) => Math.floor((COLUMNS - count * added.w) / 2);
  const alone = widgets.every((w) => row.includes(w) || w.y >= y + added.h || w.y + w.h <= y);
  const centred = row.every((w, i) => w.x === start(row.length) + i * added.w);
  if (row.length && alone && centred && start(row.length + 1) >= 0) {
    const from = start(row.length + 1);
    const place = new Map(row.map((w, i) => [w.id, from + i * added.w]));
    return [
      ...widgets.map((w) => ({ ...w, x: place.get(w.id) ?? w.x })),
      { ...added, x: from + row.length * added.w, y },
    ];
  }
  return [...widgets, { ...added, ...freeSpot(widgets, { w: added.w, h: added.h }) }];
}

/**
 * Empty rows above the first widget are air. They give way where the page has more on it than
 * the `fits` rows in sight, so that the widgets come up instead of falling under the edge.
 */
export const lift = (widgets: Widget[], fits: number): number =>
  widgets.length && rows(widgets) > fits ? Math.min(...widgets.map((w) => w.y)) : 0;

/** Rows the grid needs for everything on it. */
export const rows = (widgets: Widget[]): number => Math.max(0, ...widgets.map((w) => w.y + w.h));
