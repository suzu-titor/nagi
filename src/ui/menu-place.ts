/** Where a menu goes, and whether the pointer is on its way to a submenu. Pure sums. */

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Size {
  width: number;
  height: number;
}

export type Anchor =
  /** Under the button that opened it, or over it when there is no room below (or `prefer: "above"`). */
  | { kind: "under"; box: Box; align: "start" | "end"; prefer?: "above" | "below" }
  /** Where the pointer or the caret is. */
  | { kind: "point"; x: number; y: number }
  /** A submenu: beside the panel it came from, level with its row. */
  | { kind: "beside"; row: Box; panel: Box };

export interface Spot {
  x: number;
  y: number;
  /** Set when it has to scroll. */
  maxHeight?: number;
  /** Where it grows from, relative to its own corner. */
  origin: string;
}

const EDGE = 8;
const GAP = 6;
/** Below this a menu squeezed beside its button is no use, and covers it instead. */
const LEAST = 220;

const within = (value: number, size: number, room: number) =>
  Math.max(EDGE, Math.min(value, room - size - EDGE));

export function place(anchor: Anchor, size: Size, view: Size): Spot {
  const { width, height } = size;
  const whole = view.height - EDGE * 2;
  const spot = (x: number, y: number, from: [number, number], maxHeight?: number): Spot => ({
    x,
    y,
    maxHeight,
    origin: `${from[0] - x}px ${from[1] - y}px`,
  });

  if (anchor.kind === "under") {
    const { box } = anchor;
    const x = within(anchor.align === "end" ? box.right - width : box.left, width, view.width);
    const from = anchor.align === "end" ? box.right : box.left;
    const below = view.height - EDGE - (box.bottom + GAP);
    const above = box.top - GAP - EDGE;
    if (anchor.prefer === "above") {
      if (height <= above) return spot(x, box.top - GAP - height, [from, box.top]);
      if (height <= below) return spot(x, box.bottom + GAP, [from, box.bottom]);
    } else {
      if (height <= below) return spot(x, box.bottom + GAP, [from, box.bottom]);
      if (height <= above) return spot(x, box.top - GAP - height, [from, box.top]);
    }
    const room = Math.max(below, above);
    if (room < Math.min(height, LEAST)) {
      return spot(x, within(box.bottom + GAP, height, view.height), [from, box.bottom], whole);
    }
    return below >= above
      ? spot(x, box.bottom + GAP, [from, box.bottom], below)
      : spot(x, EDGE, [from, box.top], above);
  }

  if (anchor.kind === "point") {
    // Opens away from the pointer, towards whichever side has room, as Windows does.
    const right = anchor.x + width <= view.width - EDGE || anchor.x - width < EDGE;
    const x = within(right ? anchor.x : anchor.x - width, width, view.width);
    const down = anchor.y + height <= view.height - EDGE || anchor.y - height < EDGE;
    const y = within(down ? anchor.y : anchor.y - height, height, view.height);
    return spot(x, y, [anchor.x, anchor.y], height > whole ? whole : undefined);
  }

  const { row, panel } = anchor;
  const overlap = 4;
  const right = panel.right - overlap;
  const left = panel.left - width + overlap;
  const fitsRight = right + width <= view.width - EDGE;
  const x = fitsRight ? right : left >= EDGE ? left : within(right, width, view.width);
  const y = within(row.top - GAP, height, view.height);
  return spot(
    x,
    y,
    [fitsRight ? panel.right : panel.left, row.top],
    height > whole ? whole : undefined,
  );
}

export type Point = [number, number];

/**
 * Whether a pointer that moved from `was` to `now` is heading for the open submenu: it
 * stays in the triangle between where it was and the submenu's near corners. While it
 * does, the rows it crosses on the way do not take over.
 */
export function heading(was: Point, now: Point, sub: Box): boolean {
  if (was[0] === now[0] && was[1] === now[1]) return false;
  const near = was[0] <= sub.left ? sub.left : was[0] >= sub.right ? sub.right : null;
  if (near === null) return false;
  // A little slack above and below, for a hand that is not a ruler.
  const a: Point = [near, sub.top - 8];
  const b: Point = [near, sub.bottom + 8];
  const side = (p: Point, q: Point, r: Point) =>
    (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1]);
  const d = [side(now, was, a), side(now, a, b), side(now, b, was)];
  return !(d.some((v) => v < 0) && d.some((v) => v > 0));
}
