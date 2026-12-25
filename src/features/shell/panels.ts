import type { Side } from "../../lib/prefs/frame";

/** Saved size limits. These match `normalizeSession` in src/lib/session.ts. */
export const LIMITS = {
  rail: [180, 360],
  right: [300, 900],
  bottom: [120, 700],
  split: [0.2, 0.8],
} as const;

/** The desk around a sheet and between two, as --desk draws it. Splitters lie inside it. */
export const GUTTER = 8;
/** Below this width the window shows one pane at a time. */
export const NARROW = 844;
const MIN_DOCUMENT = 360;
const MIN_SPLIT_PANE = 240;

export function clampSize(key: keyof typeof LIMITS, value: number): number {
  const [low, high] = LIMITS[key];
  return Math.min(high, Math.max(low, value));
}

/** The panels that open beside a page. */
export type PanelName = "agent" | "notebook";
/** What stands side by side in Browse and Research. */
export type Column = "sidebar" | "page" | PanelName;
type Sides = Record<PanelName, Side>;
export interface Panel {
  name: PanelName;
  side: Side;
  width: number;
}

/** From these widths the sidebar and one side panel fit beside a page without crowding it. */
const BOTH_SIDES = 1084;
/** A kept text reflows and its list is half the work, so Research holds on to both for longer. */
const BOTH_SIDES_READING = 924;

/**
 * The panels that are open, the one opened last first. A side holds one, so of two that are
 * set to the same side only the one opened last shows.
 */
export function panelsOpen(
  last: PanelName | null,
  other: PanelName | null,
  sides: Sides,
): PanelName[] {
  if (!last) return [];
  return other && other !== last && sides[other] !== sides[last] ? [last, other] : [last];
}

/** What is open after a panel is opened or closed. Opening takes the place of one on its side. */
export function withPanel(
  open: PanelName[],
  name: PanelName,
  on: boolean,
  sides: Sides,
): PanelName[] {
  const rest = open.filter((panel) => panel !== name);
  return on ? [name, ...rest.filter((panel) => sides[panel] !== sides[name])] : rest;
}

/** The sidebar keeps the desk's width from the application rail, where the two share a side. */
export const railGap = (rail: Side | null, sidebar: Side) => (rail === sidebar ? GUTTER : 0);

const sum = (sizes: number[]) => sizes.reduce((total, size) => total + size, 0);

/**
 * Fits the sidebar and the side panels into the window without changing what is saved, so each
 * gets its own size back when the window grows again. The panels give way first, each by as much
 * as it has to spare, then the sidebar. Pass 0 for a sidebar that is away, and no panel that is
 * closed. `gap` is what the sidebar keeps from the application rail.
 */
export function fitColumns(width: number, rail: number, panels: number[], gap = 0) {
  const gutters = (panels.length + (rail ? 1 : 0)) * GUTTER;
  const room = Math.max(0, width - gap - MIN_DOCUMENT - gutters);
  const [least] = LIMITS.right;
  const spare = sum(panels.map((size) => Math.max(0, size - least)));
  const over = Math.min(spare, Math.max(0, rail + sum(panels) - room));
  const fitted = panels.map((size) =>
    Math.max(least, Math.floor(size - (spare ? (over * Math.max(0, size - least)) / spare : 0))),
  );
  return {
    rail: rail && Math.max(LIMITS.rail[0], Math.min(rail, room - sum(fitted))),
    panels: fitted,
  };
}

/** Whether a page keeps its least width beside this many panels, all at their narrowest. */
export const fits = (width: number, rail: boolean, panels: number, gap = 0) =>
  width - gap - MIN_DOCUMENT >=
  (rail ? LIMITS.rail[0] + GUTTER : 0) + panels * (LIMITS.right[0] + GUTTER);

/**
 * How the columns of Browse and Research stand in a window wide enough for more than one pane.
 * The page keeps its least width: the sidebar steps aside in a crowded window unless it was asked
 * for, and then the panel opened longest ago gives way.
 */
export function planColumns(want: {
  width: number;
  sidebar: { side: Side; width: number } | null;
  /** The one opened last first, at most one to a side. */
  panels: Panel[];
  gap?: number;
  reading?: boolean;
  /** The sidebar was asked for although the window is crowded. */
  insist?: boolean;
}) {
  const { width, sidebar, gap = 0 } = want;
  const comfortable =
    (want.reading ? BOTH_SIDES_READING : BOTH_SIDES) +
    (want.panels.length - 1) * (LIMITS.right[0] + GUTTER);
  const crowded = want.panels.length > 0 && width < comfortable;
  const beside = sidebar && (!crowded || want.insist) ? sidebar : null;
  let panels = want.panels;
  while (panels.length > 1 && !fits(width, !!beside, panels.length, beside ? gap : 0)) {
    panels = panels.slice(0, -1);
  }
  const sizes = fitColumns(
    width,
    beside?.width ?? 0,
    panels.map((panel) => panel.width),
    beside ? gap : 0,
  );
  const shown = panels.map((panel, i) => ({ ...panel, width: sizes.panels[i] as number }));
  const columns = shown.length + (sizes.rail ? 1 : 0);
  const on = (side: Side): Column[] => shown.filter((p) => p.side === side).map((p) => p.name);
  const order: Column[] = [
    ...(beside?.side === "left" ? ["sidebar" as const] : []),
    ...on("left"),
    "page",
    ...on("right"),
    ...(beside?.side === "right" ? ["sidebar" as const] : []),
  ];
  return {
    crowded,
    sidebar: sizes.rail,
    panels: shown,
    page: width - (beside ? gap : 0) - sizes.rail - sum(sizes.panels) - columns * GUTTER,
    order,
  };
}

/** The largest size a side panel can be dragged to beside the others. */
export function largestColumn(key: "rail" | "right", width: number, others: number[]): number {
  const gutters = GUTTER * (1 + others.filter(Boolean).length);
  const room = width - MIN_DOCUMENT - gutters - sum(others);
  return Math.max(LIMITS[key][0], Math.min(LIMITS[key][1], room));
}

export const canSplit = (width: number) => width >= MIN_SPLIT_PANE * 2 + GUTTER;

/** Keeps both halves usable. Returns the range the split may move in. */
export function splitRange(width: number): [number, number] {
  const smallest = Math.min(0.5, MIN_SPLIT_PANE / Math.max(1, width - GUTTER));
  return [Math.max(LIMITS.split[0], smallest), Math.min(LIMITS.split[1], 1 - smallest)];
}

export function fitSplit(width: number, split: number): number {
  const [low, high] = splitRange(width);
  return Math.min(high, Math.max(low, split));
}
