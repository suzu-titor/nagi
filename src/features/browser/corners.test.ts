// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sheetAround } from "./corners";

type Box = [left: number, top: number, right: number];

function element(box: Box, style = "") {
  const el = document.createElement("div");
  el.style.cssText = style;
  const [left, top, right] = box;
  el.getBoundingClientRect = () => ({ left, top, right }) as DOMRect;
  return el;
}

/** A page at `page` inside a sheet at `sheet` with both top corners rounded. */
function inside(sheet: Box, page: Box) {
  const outer = element(sheet, "border-top-left-radius: 20px; border-top-right-radius: 14px");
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

  it("rounds a page that fills its sheet's top", () => {
    expect(inside([10, 44, 500], [10, 44, 500])).toEqual({
      left: 20,
      right: 14,
      exponent: 2,
      color: "#212120",
    });
  });

  it("leaves square a corner the page does not reach", () => {
    expect(inside([10, 44, 500], [10, 44, 400])).toMatchObject({ left: 20, right: 0 });
  });

  it("leaves a page under a bar square", () => {
    expect(inside([10, 44, 500], [10, 82, 500])).toBeNull();
  });

  it("leaves a page square in high contrast", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(forced-colors: active)",
    }));
    expect(inside([10, 44, 500], [10, 44, 500])).toBeNull();
  });
});
