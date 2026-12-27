import { describe, expect, it } from "vitest";
import { commentsAsAttachments } from "./diff";

describe("sending comments", () => {
  it("refuses a send with no comments", () => {
    expect(commentsAsAttachments([])).toHaveLength(0);
  });

  it("makes one chip per comment, with the lines and the words", () => {
    const chips = commentsAsAttachments([
      {
        id: "a",
        path: "a.ts",
        side: "new",
        from: 2,
        to: 2,
        quote: "x",
        text: "Rename this.",
      },
      {
        id: "b",
        path: "b.ts",
        side: "old",
        from: 8,
        to: 10,
        quote: "y",
        text: "Leave this.",
      },
    ]);
    expect(chips).toHaveLength(2);
    expect(chips[1]?.title).toBe("b.ts:8-10");
  });
});
