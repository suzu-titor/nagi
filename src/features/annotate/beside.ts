/** Where the note goes: beside its part, inside the pane, and off the part while there is room. */
import type { Spot } from "../../lib/commands/pick";

type Size = { width: number; height: number };
const GAP = 10;
const between = (low: number, value: number, high: number) =>
  Math.max(low, Math.min(value, Math.max(low, high)));

/** `whole` and `pane` are both in the window. */
export function beside(whole: Spot, pane: Spot, size: Size): Spot {
  const right = pane.x + pane.width;
  const bottom = pane.y + pane.height;
  // What of the part can be seen.
  const [left, top] = [between(pane.x, whole.x, right), between(pane.y, whole.y, bottom)];
  const part = {
    x: left,
    y: top,
    width: between(left, whole.x + whole.width, right) - left,
    height: between(top, whole.y + whole.height, bottom) - top,
  };
  const x = between(pane.x + GAP, part.x, right - size.width - GAP);
  const y = between(pane.y + GAP, part.y, bottom - size.height - GAP);
  const at = (x: number, y: number) => ({ x: Math.round(x), y: Math.round(y), ...size });
  const after = part.x + part.width + GAP;
  if (after + size.width + GAP <= right) return at(after, y);
  const before = part.x - GAP - size.width;
  if (before >= pane.x + GAP) return at(before, y);
  const under = part.y + part.height + GAP;
  if (under + size.height + GAP <= bottom) return at(x, under);
  const over = part.y - GAP - size.height;
  if (over >= pane.y + GAP) return at(x, over);
  // It fills the pane, so the note lies on its lower corner.
  return at(right - size.width - GAP, bottom - size.height - GAP);
}
