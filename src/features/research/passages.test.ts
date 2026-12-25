// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Highlight, Place } from "../../lib/commands/research";
import type { PageBlock } from "../../lib/contracts";
import { findWords, placeOf, segments, wholeBlock, wordsAt } from "./passages";

const blocks: PageBlock[] = ["The sea rises.", "Then it falls.", "Every day."].map((text, i) => ({
  ...{ id: `p${i + 1}`, kind: "paragraph", level: null, text },
}));
const place = (blockId: string, start: number, endBlockId: string, end: number): Place => ({
  ...{ blockId, start, endBlockId, end },
});
const highlight = (id: string, at: Place): Highlight => ({
  ...{ id, sourceId: "s", place: at, color: "amber", note: "", text: wordsAt(blocks, at) },
  ...{ createdAt: 1, updatedAt: 1 },
});
const drawn = () => {
  document.body.innerHTML = blocks
    .map(
      (b) => `<div data-block="${b.id}"><span>${b.text.slice(0, 5)}</span>${b.text.slice(5)}</div>`,
    )
    .join("");
  return document.body;
};

describe("places in a kept text", () => {
  it("finds words again, also when they go on in the next paragraph", () => {
    const at = findWords(blocks, "rises.\nThen it");
    expect(at).toEqual(place("p1", 8, "p2", 7));
    expect(at && wordsAt(blocks, at)).toBe("rises.\nThen it");
    expect(findWords(blocks, "low water")).toBeNull();
  });

  it("measures a selection by its words, whatever it was drawn with", () => {
    const root = drawn();
    const range = document.createRange();
    range.setStart(root.querySelector("span")?.firstChild as Node, 4);
    range.setEnd(root.querySelectorAll("span")[1]?.nextSibling as Node, 3);
    // It began at the space before "sea" and ended after "Then it ", which belong to no word.
    const at = placeOf(range, root);
    expect(at && wordsAt(blocks, at)).toBe(range.toString().trim().replace("rises.", "rises.\n"));
    expect(placeOf(document.createRange(), root)).toBeNull();
  });

  it("cuts a paragraph where highlights begin and end", () => {
    const sea = highlight("a", place("p1", 4, "p1", 7));
    const over = highlight("b", place("p1", 8, "p2", 4));
    const first = segments(blocks, 0, [sea, over]);
    expect(first.map((s) => [s.text, s.highlight?.id])).toEqual([
      ...[
        ["The ", undefined],
        ["sea", "a"],
        [" ", undefined],
        ["rises.", "b"],
      ],
    ]);
    const second = segments(blocks, 1, [sea, over]);
    expect(second.map((s) => [s.text, s.highlight?.id, s.first])).toEqual([
      ...[
        ["Then", "b", false],
        [" it falls.", undefined, false],
      ],
    ]);
    expect(segments(blocks, 2, [sea], wholeBlock(blocks[2] as PageBlock))[0]?.shown).toBe(true);
  });
});
