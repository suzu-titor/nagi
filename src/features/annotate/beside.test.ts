import { describe, expect, it } from "vitest";
import { beside } from "./beside";

const pane = { x: 500, y: 100, width: 700, height: 600 };
const size = { width: 300, height: 120 };
const part = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const inside = (box: ReturnType<typeof beside>) =>
  box.x >= pane.x &&
  box.y >= pane.y &&
  box.x + box.width <= pane.x + pane.width &&
  box.y + box.height <= pane.y + pane.height;

describe("where a note goes", () => {
  it("lies to the right of its part, or to the left when there is no room", () => {
    expect(beside(part(520, 200, 100, 40), pane, size)).toMatchObject({ x: 630, y: 200 });
    expect(beside(part(1000, 200, 150, 40), pane, size)).toMatchObject({ x: 690, y: 200 });
  });

  it("goes under a wide part, or over it at the end of the page", () => {
    expect(beside(part(520, 200, 640, 40), pane, size)).toMatchObject({ x: 520, y: 250 });
    expect(beside(part(520, 640, 640, 40), pane, size)).toMatchObject({ x: 520, y: 510 });
  });

  it("stays in the pane, whatever was pointed at", () => {
    for (const spot of [
      part(500, 100, 700, 600),
      part(500, -900, 700, 4000),
      part(1190, 690, 5, 5),
      part(-200, 90, 300, 20),
    ])
      expect(inside(beside(spot, pane, size))).toBe(true);
  });
});
