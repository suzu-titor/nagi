import { describe, expect, it } from "vitest";
import { coverIn, withoutCover } from "./cover-line";

const LINE = "<!-- cover: Kites and wind | amber | plane -->";

describe("the line that names a notebook", () => {
  it("is read, and never shown", () => {
    expect(coverIn(`They fly.\n\n${LINE}`)).toEqual({
      ...{ title: "Kites and wind", color: "amber", symbol: "plane" },
    });
    expect(withoutCover(`They fly.\n\n${LINE}\n`)).toBe("They fly.");
  });
  it("is not shown while it arrives", () => {
    for (let n = 4; n <= LINE.length; n += 1) {
      expect(withoutCover(`They fly.\n\n${LINE.slice(0, n)}`)).toBe("They fly.");
    }
  });
  it("leaves out what is not in the lists, and other comments in the text", () => {
    expect(coverIn("<!-- cover: Kites | gold | dragon -->")).toEqual({
      ...{ title: "Kites", color: null, symbol: null },
    });
    expect(coverIn("They fly.")).toBeNull();
    expect(withoutCover("a <!-- b --> c")).toBe("a <!-- b --> c");
  });
});
