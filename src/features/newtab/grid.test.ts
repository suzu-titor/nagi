import { describe, expect, it } from "vitest";
import type { Widget, WidgetKind } from "../../lib/prefs/newtab";
import {
  freeSpot,
  join,
  lift,
  moveTo,
  overlaps,
  readingOrder,
  resizeTo,
  rows,
  settle,
} from "./grid";

const widget = (id: string, x: number, y: number, w = 4, h = 2): Widget => ({
  ...{ id, kind: "notes" as WidgetKind, x, y, w, h },
  fill: 0,
  options: {},
});
const at = (list: Widget[]) => Object.fromEntries(list.map((w) => [w.id, [w.x, w.y, w.w, w.h]]));
const crowded = (list: Widget[]) =>
  list.some((a) => list.some((b) => a.id < b.id && overlaps(a, b)));

describe("the widget grid", () => {
  const board = [widget("a", 0, 0), widget("b", 4, 0), widget("c", 0, 2), widget("d", 8, 6)];

  it("moves others out of the way and leaves the rest where they are", () => {
    const moved = moveTo(board, "b", 0, 0);
    expect(at(moved)).toEqual({
      a: [0, 2, 4, 2],
      b: [0, 0, 4, 2],
      c: [0, 4, 4, 2],
      d: [8, 6, 4, 2],
    });
    expect(crowded(moved)).toBe(false);
  });

  it("keeps a moved or grown widget on the grid", () => {
    expect(at(moveTo(board, "a", 40, -3)).a).toEqual([8, 0, 4, 2]);
    expect(at(resizeTo(board, "d", 40, 40)).d).toEqual([8, 6, 4, 8]);
    expect(at(resizeTo(board, "a", 1, 1)).a).toEqual([0, 0, 2, 2]);
    expect(crowded(resizeTo(board, "a", 12, 4))).toBe(false);
  });

  it("repairs overlapping saved layouts without losing anything", () => {
    const settled = settle([widget("a", 0, 0, 12), widget("b", 0, 0, 12), widget("c", 0, 1, 12)]);
    expect(settled.map((w) => w.id)).toEqual(["a", "b", "c"]);
    expect(crowded(settled)).toBe(false);
  });

  it("finds room for a new widget, in the middle where it can", () => {
    expect(freeSpot([], { w: 6, h: 2 })).toEqual({ x: 3, y: 0 });
    expect(freeSpot([widget("a", 3, 0, 6)], { w: 6, h: 2 })).toEqual({ x: 3, y: 2 });
    expect(freeSpot([widget("a", 0, 0, 8)], { w: 4, h: 1 })).toEqual({ x: 8, y: 0 });
  });

  it("puts widgets of one size in a row that stays centred", () => {
    const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => widget(id, 0, 0)) as Widget[];
    const clock = widget("clock", 2, 0, 8);
    let page = join(join([clock], a as Widget), b as Widget);
    expect(at(page)).toMatchObject({ clock: [2, 0, 8, 2], a: [2, 2, 4, 2], b: [6, 2, 4, 2] });
    page = join(page, c as Widget);
    expect(at(page)).toMatchObject({ a: [0, 2, 4, 2], b: [4, 2, 4, 2], c: [8, 2, 4, 2] });
    page = join(page, d as Widget);
    expect(at(page)).toMatchObject({ c: [8, 2, 4, 2], d: [4, 4, 4, 2] });
  });

  it("leaves a row the person arranged as it is", () => {
    const page = join([widget("a", 1, 0)], widget("b", 0, 0));
    expect(at(page)).toEqual({ a: [1, 0, 4, 2], b: [5, 0, 4, 2] });
  });

  it("gives up the empty rows on top only when the page has more than fits", () => {
    const page = [widget("clock", 2, 1, 8), widget("tasks", 4, 5, 4)];
    expect(lift(page, 7)).toBe(0);
    expect(lift(page, 6)).toBe(1);
    expect(lift([], 6)).toBe(0);
  });

  it("reads top to bottom, left to right", () => {
    expect(
      readingOrder([widget("c", 0, 4), widget("b", 6, 0), widget("a", 0, 0)]).map((w) => w.id),
    ).toEqual(["a", "b", "c"]);
    expect(rows(board)).toBe(8);
    expect(rows([])).toBe(0);
  });
});
