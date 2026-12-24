import { describe, expect, it } from "vitest";
import { citedIn, numbered, pageLink } from "./cite";
import { asParagraphs, findPassage, paragraphEnd, trimmed } from "./passage";
import { source } from "./test-backend";

describe("finding the passage a reply is about", () => {
  it("takes the one at the place it was followed to, even when there are twins", () => {
    expect(findPassage("tide tide", "tide", { from: 5, to: 9 })).toEqual({ from: 5, to: 9 });
  });
  it("finds a passage that moved, as long as there is only one", () => {
    expect(findPassage("new words. tide", "tide", { from: 0, to: 0 })).toEqual({
      from: 11,
      to: 15,
    });
  });
  it("refuses to guess between twins or when the words changed", () => {
    expect(findPassage("tide tide", "tide", null)).toBeNull();
    expect(findPassage("tides turn", "tide turns", { from: 0, to: 5 })).toBeNull();
  });
});

describe("putting text below a passage", () => {
  it("goes after the whole paragraph, and stops at a list, quote or heading", () => {
    expect(paragraphEnd("one\ntwo\n\nthree", 1)).toBe(7);
    expect(paragraphEnd("one\n- item", 1)).toBe(3);
    expect(paragraphEnd("last", 2)).toBe(4);
  });
  it("adds only the empty lines that are missing", () => {
    expect(asParagraphs("one\n\ntwo", 3, "new")).toBe("\n\nnew");
    expect(asParagraphs("one two", 4, "new")).toBe("\n\nnew\n\n");
    expect(asParagraphs("", 0, " new\n")).toBe("new");
  });
  it("leaves spaces around a selection out of it", () => {
    expect(trimmed("a  word \n", { from: 1, to: 9 })).toEqual({ from: 3, to: 7 });
    expect(trimmed("   ", { from: 0, to: 3 })).toEqual({ from: 3, to: 3 });
  });
});

describe("citations", () => {
  const all = [source("aaaaaa"), source("bbbbbb"), source("cccccc")];
  it("are numbered by first use, whatever order the sources are saved in", () => {
    const numbers = numbered("x[^cccccc] y[^aaaaaa] z[^cccccc]", all);
    expect([...numbers]).toEqual([
      ["cccccc", 1],
      ["aaaaaa", 2],
    ]);
  });
  it("do not count in code, or when the source does not exist", () => {
    const text = "`x[^aaaaaa]`\n```\n[^bbbbbb]\n```\n[^zzzzzz] real[^cccccc]";
    expect([...numbered(text, all)]).toEqual([["cccccc", 1]]);
    expect(citedIn(text, all).map((s) => s.id)).toEqual(["cccccc"]);
  });
  it("keeps a page link whole when the title has brackets", () => {
    expect(pageLink("A [draft]", "n1")).toBe("[A  draft](nagi:note/n1)");
  });
});
