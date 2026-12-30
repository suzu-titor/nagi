import { describe, expect, it } from "vitest";
import type { T3Thread } from "../../lib/commands/t3";
import { newsOf, wording } from "./news";

const thread = (id: string, state: T3Thread["state"], more: Partial<T3Thread> = {}): T3Thread => ({
  ...{ id, state, workspaceId: "harbour", title: `Fix ${id}`, unread: true, settled: false },
  ...{ page: null, asks: [], createdAt: 1, updatedAt: 1, ...more },
});

describe("news from Build", () => {
  it("speaks of what ended or waits, the most pressing first", () => {
    const before = [thread("a", "working"), thread("b", "working"), thread("c", "working")];
    const now = [thread("a", "done"), thread("b", "permission"), thread("c", "working")];
    expect(newsOf(before, now).map((t) => t.id)).toEqual(["b", "a"]);
    expect(wording(newsOf(before, now))).toBe("2 conversations in Build finished or need you");
  });

  it("speaks of one that was over before it was seen at work", () => {
    expect(newsOf([], [thread("a", "done", { createdAt: 5 })], 2).map((t) => t.id)).toEqual(["a"]);
  });

  it("says each thing once, and nothing of what was there at the start or has been read", () => {
    const done = thread("a", "done");
    expect(newsOf(null, [done])).toEqual([]);
    expect(newsOf([], [done], 2)).toEqual([]);
    expect(newsOf([done], [done])).toEqual([]);
    expect(newsOf([thread("a", "working")], [thread("a", "done", { unread: false })])).toEqual([]);
    expect(wording([thread("a", "question")])).toBe("Has a question: Fix a");
  });
});
