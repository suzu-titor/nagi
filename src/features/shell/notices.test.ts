// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { ThreadSummary } from "../../lib/contracts";
import { byPressing, homeOf, newsOf, wording } from "./notices";

const thread = (id: string, over: Partial<ThreadSummary> = {}) =>
  ({
    ...{ id, title: `About ${id}`, workspaceId: "p", state: "done", needsAnswer: false },
    ...{ helpersActive: 0, reviewOpen: false, asks: false, mode: "ask" },
    ...over,
  }) as ThreadSummary;

describe("where a conversation is opened", () => {
  it.each([
    ["build", "build", "build"],
    ["ask", "research", "research"],
    ["ask", "browse", "browse"],
    ["build", "browse", "build"],
    [null, null, "browse"],
  ] as const)("a %s of %s is in %s", (mode, origin, home) => {
    expect(homeOf({ mode, origin })).toBe(home);
  });
});

describe("what is said about conversations", () => {
  it("names one that finished, and only once", () => {
    const ended = new Set(["a"]);
    const news = newsOf([thread("a"), thread("b")], ended, new Set());
    expect(wording(news)).toBe("Finished: About a");
    expect(newsOf([thread("a")], ended, new Set())).toEqual([]);
  });

  it("waits for a conversation whose helpers still work", () => {
    const ended = new Set(["a"]);
    expect(newsOf([thread("a", { helpersActive: 1 })], ended, new Set())).toEqual([]);
    expect(newsOf([thread("a")], ended, new Set())).toHaveLength(1);
  });

  it("says nothing about a helper that finished, or one the person stopped", () => {
    const ended = new Set(["helper", "a"]);
    expect(newsOf([thread("a", { state: "cancelled" })], ended, new Set())).toEqual([]);
    expect(ended.size).toBe(0);
  });

  it("asks for permission once for each time it is needed", () => {
    const asking = new Set<string>();
    const waits = [thread("a", { state: "running", needsAnswer: true })];
    expect(wording(newsOf(waits, new Set(), asking))).toBe("Needs permission: About a");
    expect(newsOf(waits, new Set(), asking)).toEqual([]);
    newsOf([thread("a", { state: "running" })], new Set(), asking);
    expect(newsOf(waits, new Set(), asking)).toHaveLength(1);
  });

  it("makes one line of several, and opens the most pressing first", () => {
    const threads = [thread("a"), thread("b", { state: "failed" }), thread("c")];
    const news = newsOf(threads, new Set(["a", "b", "c"]), new Set());
    expect(wording(news)).toBe("3 conversations finished or need you");
    expect(wording(news.filter((n) => n.state === "done"))).toBe("2 conversations finished");
    expect(byPressing(news)[0]?.thread.id).toBe("b");
  });
});
