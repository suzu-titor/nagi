import { describe, expect, it } from "vitest";
import { citedIn, fitted, numbered, pageLink, uncovered } from "./cite";
import { asParagraphs, findPassage, paragraphAround, paragraphEnd, trimmed } from "./passage";
import { source } from "./test-backend";

describe("finding the passage a reply is about", () => {
  it("takes the one at the place it was followed to, even when there are twins", () => {
    expect(findPassage("tide tide", "tide", { from: 5, to: 9 })).toEqual({ from: 5, to: 9 });
  });
  it("finds the only one like it when its place is not known", () => {
    expect(findPassage("new words. tide", "tide", null)).toEqual({ from: 11, to: 15 });
  });
  it("does not take the same words somewhere else for it", () => {
    expect(findPassage("tidal now. tide", "tide", { from: 0, to: 5 })).toBeNull();
    // Deleted, with its twin right behind it.
    expect(findPassage("tide", "tide", { from: 0, to: 0 })).toBeNull();
    expect(findPassage("the tide", "tide", { from: 5, to: 8 })).toEqual({ from: 4, to: 8 });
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
  it("never splits a quote, a table or code", () => {
    const code = "Before.\n\n```js\none\n\ntwo\n```\nafter";
    const end = code.indexOf("\nafter");
    for (const inside of ["```js", "one", "two"]) {
      expect(paragraphEnd(code, code.indexOf(inside) + 1)).toBe(end);
    }
    expect(paragraphEnd(code, 2)).toBe(7);
    expect(paragraphEnd("~~~\n```\n~~~\n\nx", 5)).toBe(11);
    expect(paragraphEnd("```\nnever closed", 6)).toBe(16);
    expect(paragraphEnd("> one\n>\n> two\n\nx", 3)).toBe(13);
    expect(paragraphEnd("| a |\n| - |\n| b |\n- item", 2)).toBe(17);
  });
  it("stays on an empty line", () => {
    expect(paragraphEnd("one\n\ntwo", 4)).toBe(4);
  });
  it("finds where the paragraph begins", () => {
    expect(paragraphAround("one\n\ntwo\nthree\n- item", 10)).toEqual({ from: 5, to: 14 });
    expect(paragraphAround("```\ncode\n```\ntext", 15)).toEqual({ from: 13, to: 17 });
    expect(paragraphAround("- a\n- b\n  more", 5)).toEqual({ from: 4, to: 14 });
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
  it("leads two passages that are the same to one source", () => {
    const twin = { ...source("aaaaaa"), id: "zzzzzz" };
    expect(fitted("x[^zzzzzz] y[^bbbbbb]", [twin, source("bbbbbb")], [source("aaaaaa")])).toEqual({
      body: "x[^aaaaaa] y[^bbbbbb]",
      sources: [source("bbbbbb")],
    });
    // Without the passage nobody can tell whether it is the same one.
    const bare = [source("aaaaaa", null), { ...source("aaaaaa", null), id: "zzzzzz" }];
    expect(fitted("x[^zzzzzz]", bare, []).sources).toHaveLength(2);
  });
  it("tells which sources a text still needs", () => {
    expect(uncovered("a[^aaaaaa] b[^zzzzzz] `c[^yyyyyy]`", all)).toEqual(["zzzzzz"]);
  });
  it("keeps a page link whole when the title has brackets", () => {
    expect(pageLink("A [draft]", "n1")).toBe("[A  draft](nagi:note/n1)");
  });
});
