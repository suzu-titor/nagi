// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sheetAround } from "./corners";

type Box = [left: number, top: number, right: number, bottom: number];

function element(box: Box, style = "") {
  const el = document.createElement("div");
  el.style.cssText = style;
  const [left, top, right, bottom] = box;
  el.getBoundingClientRect = () => ({ left, top, right, bottom }) as DOMRect;
  return el;
}

/** A page at `page` inside a sheet at `sheet`, rounded a little differently at each corner. */
function inside(sheet: Box, page: Box) {
  const outer = element(sheet, "border-radius: 20px 14px 12px 10px");
  outer.className = "sheet";
  const pane = element(page);
  outer.append(pane);
  document.body.append(outer);
  return sheetAround(pane);
}

describe("sheetAround", () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    document.body.replaceChildren();
    document.documentElement.style.setProperty("--chrome", "#212120");
  });

  it("rounds all four corners of a page that fills its sheet", () => {
    expect(inside([10, 44, 500, 700], [10, 44, 500, 700])).toEqual({
      radii: [20, 14, 12, 10],
      scale: 1,
      exponent: 2,
      color: "#212120",
    });
  });

  it("leaves square a corner the page does not reach", () => {
    expect(inside([10, 44, 500, 700], [10, 44, 400, 700])).toMatchObject({
      radii: [20, 0, 0, 10],
    });
  });

  it("rounds only the bottom of a page under a bar", () => {
    expect(inside([10, 44, 500, 700], [10, 82, 500, 700])).toMatchObject({
      radii: [0, 0, 12, 10],
    });
  });

  it("leaves a page square in high contrast", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(forced-colors: active)",
    }));
    expect(inside([10, 44, 500, 700], [10, 44, 500, 700])).toBeNull();
  });
});
