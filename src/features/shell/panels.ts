/** Saved size limits. These match `normalizeSession` in src/lib/session.ts. */
export const LIMITS = {
  rail: [180, 360],
  right: [300, 900],
  bottom: [120, 700],
  split: [0.2, 0.8],
} as const;

/** Splitters take real space, because a native page would cover an overlap. */
export const GUTTER = 6;
/** Below this width the window shows one pane at a time. */
export const NARROW = 860;
const MIN_DOCUMENT = 360;
const MIN_DOCUMENT_HEIGHT = 160;
const MIN_SPLIT_PANE = 240;

export function clampSize(key: keyof typeof LIMITS, value: number): number {
  const [low, high] = LIMITS[key];
  return Math.min(high, Math.max(low, value));
}

/**
 * Fits the rail and right panel into the window without changing what is saved,
 * so a panel gets its own size back when the window grows again. The right
 * panel gives way first, then the rail. Pass 0 for a closed panel.
 */
export function fitColumns(width: number, rail: number, right: number) {
  const gutters = (rail ? GUTTER : 0) + (right ? GUTTER : 0);
  const room = Math.max(0, width - MIN_DOCUMENT - gutters);
  const fittedRight = right && Math.max(LIMITS.right[0], Math.min(right, room - rail));
  const fittedRail = rail && Math.max(LIMITS.rail[0], Math.min(rail, room - fittedRight));
  return { rail: fittedRail, right: fittedRight };
}

/** The largest size a side panel can be dragged to beside the other one. */
export function largestColumn(key: "rail" | "right", width: number, other: number): number {
  const gutters = GUTTER + (other ? GUTTER : 0);
  const room = width - MIN_DOCUMENT - gutters - other;
  return Math.max(LIMITS[key][0], Math.min(LIMITS[key][1], room));
}

export function fitBottom(height: number, bottom: number): number {
  const room = height - MIN_DOCUMENT_HEIGHT - GUTTER;
  return Math.max(LIMITS.bottom[0], Math.min(bottom, room));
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
