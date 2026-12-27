import { describe, expect, it } from "vitest";
import { continueList, indentListLine, markdownPieces } from "./composer-markdown";

const join = (pieces: ReturnType<typeof markdownPieces>) => pieces.map((p) => p.text).join("");

describe("markdownPieces", () => {
  it("shows skills as named", () => {
    expect(markdownPieces("Use $tide-table now", [], ["$tide-table"])).toEqual([
      { text: "Use ", kind: "plain" },
      { text: "$tide-table", kind: "named" },
      { text: " now", kind: "plain" },
    ]);
  });
  it("preserves exact text while styling headings, bold, italic, code, quotes, lists and fences", () => {
    const sample = [
      "# Plan for today",
      "- Fix **bold** and *italic* and `clamp()`",
      "1. Check @src/math_utils.ts carefully",
      "> Keep it simple",
      "```ts",
      "const x = **not_bold**;",
      "```",
    ].join("\n");
    const items = [
      {
        kind: "path" as const,
        id: "src/math_utils.ts",
        title: "math_utils.ts",
        path: "src/math_utils.ts",
        folder: false,
      },
    ];
    const pieces = markdownPieces(sample, items);
    expect(join(pieces)).toBe(sample);
    expect(pieces.some((p) => p.kind === "heading" && p.text.includes("Plan for today"))).toBe(
      true,
    );
    expect(pieces.some((p) => p.kind === "bold" && p.text === "bold")).toBe(true);
    expect(pieces.some((p) => p.kind === "italic" && p.text === "italic")).toBe(true);
    expect(pieces.some((p) => p.kind === "code" && p.text === "clamp()")).toBe(true);
    expect(pieces.some((p) => p.kind === "named" && p.text === "@src/math_utils.ts")).toBe(true);
    expect(pieces.some((p) => p.kind === "quote" && p.text.includes("Keep it simple"))).toBe(true);
    expect(pieces.some((p) => p.kind === "fence" && p.text === "```ts")).toBe(true);
    expect(pieces.some((p) => p.kind === "codeblock" && p.text.includes("const x"))).toBe(true);
  });

  it("does not turn snake_case identifiers into italics", () => {
    const text = "Check foo_bar_baz now";
    const pieces = markdownPieces(text, []);
    expect(join(pieces)).toBe(text);
    expect(pieces.every((p) => p.kind === "plain")).toBe(true);
  });
});

describe("continueList", () => {
  it("continues bullet, numbered, and task lists", () => {
    const bullet = continueList("- first item", 12, 12);
    expect(bullet).toEqual({ text: "- first item\n- ", caret: 15 });

    const numbered = continueList("  2. second", 11, 11);
    expect(numbered).toEqual({ text: "  2. second\n  3. ", caret: 17 });

    const task = continueList("- [x] done", 10, 10);
    expect(task).toEqual({ text: "- [x] done\n- [ ] ", caret: 17 });
  });

  it("exits the list when pressing newline on an empty item", () => {
    const text = "- one\n- ";
    const res = continueList(text, text.length, text.length);
    expect(res).toEqual({ text: "- one\n", caret: 6 });
  });

  it("indents and outdents list lines on Tab", () => {
    const ind = indentListLine("- item", 6, 6, false);
    expect(ind).toEqual({ text: "  - item", caret: 8 });
    const out = indentListLine("  - item", 8, 8, true);
    expect(out).toEqual({ text: "- item", caret: 6 });
  });
});
