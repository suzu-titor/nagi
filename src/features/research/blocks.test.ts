import { describe, expect, it } from "vitest";
import { keptText, textKind } from "./blocks";

const kept = (text: string, kind: Parameters<typeof keptText>[1] = "markdown") =>
  keptText(text, kind).blocks.map((b) => [b.kind, b.text]);

describe("a file or a notebook page kept as a source", () => {
  it("keeps the words and drops the marks that only style them", () => {
    expect(kept("# Tides\n\nA **strong** current, see [the table](https://x.test).[^s1]")).toEqual([
      ["heading", "Tides"],
      ["paragraph", "A strong current, see the table."],
    ]);
  });

  it("tells lists, quotes, code and tables apart", () => {
    const text =
      "- one\n- two\n\n> said\n\n```js\nlet a = 1;\n\nlet b;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |";
    expect(kept(text)).toEqual([
      ["list", "- one\n- two"],
      ["quote", "said"],
      ["code", "let a = 1;\n\nlet b;"],
      ["table", "a | b\n1 | 2"],
    ]);
  });

  it("numbers the blocks, so a highlight can find its way back", () => {
    expect(keptText("One.\n\nTwo.", "text").blocks.map((b) => b.id)).toEqual(["p1", "p2"]);
  });

  it("knows a file by its name", () => {
    expect(["a/notes.md", "LICENSE", "log.txt", "src/tide.rs"].map(textKind)).toEqual([
      ...["markdown", "text", "text", "code"],
    ]);
  });

  it("keeps the first part of a text that is too long, and says so", () => {
    const long = keptText(Array(6_000).fill("A line.").join("\n\n"), "text");
    expect(long.blocks).toHaveLength(5_000);
    expect(long.omitted.truncated).toBe(true);
    expect(keptText("Short.", "text").omitted.truncated).toBe(false);
  });
});
