import { describe, expect, it } from "vitest";
import { citations, citedIds, findPassage, toNote } from "./citations";
import { page } from "./fixtures";

const sent = [page("S1", ["First.", "Second.", "Third.", "Fourth."]), page("S2", ["Other."])];

describe("ids a reply may cite", () => {
  it("finds S1.p4 when that passage was sent", () => {
    expect(findPassage(sent, "S1.p4")?.text).toBe("Fourth.");
    const { found, missing } = citations("It dries [S1.p4].", sent);
    expect(found).toMatchObject([{ number: 1, id: "S1.p4", text: "Fourth." }]);
    expect(missing).toEqual([]);
  });

  it("reads a list joined with commas or semicolons, once each", () => {
    expect(citedIds("See [S1.p4; S2.p1, S1.p4].")).toEqual(["S1.p4", "S2.p1"]);
    const { found } = citations("See [S1.p4; S2.p1].", sent);
    expect(found.map((c) => [c.number, c.id])).toEqual([
      [1, "S1.p4"],
      [2, "S2.p1"],
    ]);
  });

  it("does not treat a bare id, a short note marker, or an unsent passage as a source", () => {
    expect(citedIds("S1.p4 and [^abc] and [^abc123]")).toEqual(["abc123"]);
    expect(citations("S1.p4", sent).found).toEqual([]);
    expect(citations("[S1.p5]", sent).missing).toEqual(["S1.p5"]);
  });

  it("turns S1.p4 into a notebook marker and keeps the fourth passage", () => {
    const { body, sources } = toNote("Low water [S1.p4].", sent);
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({ excerpt: "Fourth.", url: "https://s1.example.com/" });
    expect(body).toBe(`Low water[^${sources[0]?.id}].`);
  });

  it("leaves citation-like text inside inline or fenced code untouched", () => {
    const reply = "Use `[S1.p4]` or `[^abc123]` as examples [S1.p4].\n\n```\n[S2.p1]\n```";
    expect(citedIds(reply)).toEqual(["S1.p4"]);
    const { body, sources } = toNote(reply, sent);
    expect(sources).toHaveLength(1);
    expect(body).toBe(
      `Use \`[S1.p4]\` or \`[^abc123]\` as examples[^${sources[0]?.id}].\n\n\`\`\`\n[S2.p1]\n\`\`\``,
    );
  });

  it.each([
    ["words before it", "Read `row[S1.p4]` here"],
    ["double backticks", "Read ``a ` row[S1.p4]`` here"],
    ["a block with an empty line", "```ts\nconst a = 1;\n\nrow[S1.p4];\n```"],
    ["a block with other fences inside", "~~~\n```\n\nrow[S1.p4]\n~~~"],
    ["a block inside a list", "1. Run\n\n   ```\n   row[S1.p4]\n\n   more[S1.p4]\n   ```"],
    ["a block that is not closed", "```\none\n\nrow[S1.p4]"],
  ])("keeps code as it was written: %s", (_, code) => {
    const { body, sources } = toNote(`Low water [S1.p4].\n\n${code}`, sent);
    expect(body).toBe(`Low water[^${sources[0]?.id}].\n\n${code}`);
    expect(citedIds(code)).toEqual([]);
  });

  it("keeps code right before a marker, and drops the spaces between them", () => {
    const { body, sources } = toNote("Use `x`[S1.p4] or `y `  [S1.p4].", sent);
    const mark = `[^${sources[0]?.id}]`;
    expect(body).toBe(`Use \`x\`${mark} or \`y \`${mark}.`);
  });

  it("reads on after code, and after a backtick that opens nothing", () => {
    expect(citedIds("```\nx\n```\n\nHigh [S1.p1].")).toEqual(["S1.p1"]);
    expect(citedIds("A ` alone, then [S1.p1].")).toEqual(["S1.p1"]);
    expect(citedIds("Use `x` then [S1.p1] and `y`.")).toEqual(["S1.p1"]);
  });
});
