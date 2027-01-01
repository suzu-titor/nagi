import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRun, ContextAttachment } from "../../lib/contracts";

const call = vi.hoisted(() => vi.fn());
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call,
  on: async () => () => {},
}));

import { followLookup, isLookingUp, lookUp, stopLookup } from "./lookup";
import { answersLookup, lookupIn, MAY_LOOK_UP, maybeLookup, searchesIn } from "./lookup-words";
import { emptyDraft } from "./state";
import { nextTurn } from "./turn";

const page = (id: string, label: string, url: string): ContextAttachment => ({
  ...{ kind: "page", id, label, title: id, tabId: "", source: { url, title: id, capturedAt: 1 } },
  blocks: [{ id: "p1", kind: "paragraph", level: null, text: "What this page says" }],
  omitted: { truncated: false, frames: 0, fields: 0 },
});
const run = (id: string, reply: string, more: Partial<AgentRun> = {}): AgentRun =>
  ({
    ...{ id, threadId: "t", workspaceId: "w", mode: "ask", provider: "claude", model: "small" },
    ...{ effort: null, text: "search it up then", context: [], earlier: [], target: null },
    ...{
      state: "done",
      review: "none",
      approvals: [],
      transcript: [{ kind: "text", text: reply }],
    },
    ...more,
  }) as unknown as AgentRun;
const capture = (url: string, characters = 20_000) => ({
  ...{ id: `c-${url}`, tabId: "", scope: "page", characters },
  source: { url, title: `About ${url}`, capturedAt: 2 },
  blocks: Array.from({ length: 20 }, (_, i) => ({
    ...{ id: `p${i + 1}`, kind: "paragraph", level: null, text: "x".repeat(1_000) },
  })),
  omitted: { truncated: false, frames: 0, fields: 0 },
});

describe("what a reply asks for", () => {
  it("takes the searches, and nothing from an answer", () => {
    expect(searchesIn("Search: gog unlocked safe reddit")).toEqual(["gog unlocked safe reddit"]);
    expect(searchesIn('I will look that up.\n\n- **Search:** "a b"\nsearch: c')).toEqual([
      ...["a b", "c"],
    ]);
    expect(searchesIn("It is safe.\n\nMost people say so.\nSearch: x")).toBeNull();
    expect(searchesIn("**Herbs**\nSearch: basil")).toBeNull();
    expect(searchesIn("Search is a button at the top.")).toBeNull();
    expect(searchesIn("")).toBeNull();
  });

  it("never sends an address, a key or a long number to a search engine", () => {
    expect(
      searchesIn("Search: who is ann@example.com\nSearch: 4111 1111 1111 1111\nSearch: tides"),
    ).toEqual(["tides"]);
    expect(searchesIn("Search: sk-abcdefghij0123456789abcdef")).toEqual([]);
  });

  it("knows one while it arrives", () => {
    expect(maybeLookup(run("a", "Sea"))).toBe(true);
    expect(maybeLookup(run("a", "Sea water is salty"))).toBe(false);
    expect(lookupIn(run("a", "Search: x", { mode: "build" }))).toBeNull();
  });

  it("leaves a question that was asked again out of what goes along", () => {
    const first = run("a", "Search: x");
    const second = run("b", "It is fine.");
    expect(answersLookup(second, first)).toBe(true);
    expect(answersLookup({ ...second, earlier: ["a"] }, first)).toBe(false);
    const { earlier } = nextTurn([first, second], { ...emptyDraft(), text: "And now?" });
    expect(earlier.map((r) => r.id)).toEqual(["b"]);
  });
});

describe("looking something up", () => {
  const asked = () => call.mock.calls.filter(([name]) => name === "ask_start").map(([, a]) => a);
  let found: { url: string; title: string }[] = [];
  let runs: AgentRun[] = [];
  beforeEach(() => {
    call.mockReset();
    found = ["a", "b", "c", "d", "e", "f"].map((n) => ({ url: `https://${n}.com/`, title: n }));
    call.mockImplementation(async (name: string, args: { address: string }) => {
      if (name === "thread_open") return { runs };
      if (name === "lookup_search") return found;
      if (name === "lookup_read") return capture(args.address);
      return name === "ask_start" ? "next" : [];
    });
  });

  it("asks the same again with a few pages, shortened, after the source that was there", async () => {
    const mine = page("shop", "S1", "https://shop.com/");
    runs = [run("a", "Search: shop safe", { context: [mine] })];
    await followLookup({ workspaceId: "w", threadId: "t" }, "a");
    const [again] = asked();
    expect(again).toMatchObject({ text: "search it up then", provider: "claude", model: "small" });
    expect(again.context.map((c: { label: string }) => c.label)).toEqual([
      "S1",
      "S2",
      "S3",
      "S4",
      "S5",
    ]);
    expect(again.context[1].omitted.truncated).toBe(true);
    expect(again.prompt.startsWith("search it up then\n\n---\nYou asked Nagi")).toBe(true);
    expect(again.prompt).toContain("S2, S3, S4, S5");
    expect(again.prompt).not.toContain(MAY_LOOK_UP.trim());
    expect(again.prompt.length).toBeLessThan(45_000);
    expect(isLookingUp("t")).toBe(false);
  });

  it("starts nothing for an answer, or when it was stopped", async () => {
    runs = [run("a", "It is safe.")];
    await followLookup({ workspaceId: "w", threadId: "t" }, "a");
    expect(call.mock.calls.map(([name]) => name)).toEqual(["thread_open"]);
    runs = [run("a", "Search: x")];
    const going = lookUp(runs[0] as AgentRun);
    expect(isLookingUp("t")).toBe(true);
    stopLookup("a");
    await going;
    expect(asked()).toEqual([]);
  });

  it("does not come after a question that was asked since", async () => {
    runs = [run("a", "Search: x"), run("b", "Something else", { text: "Never mind" })];
    await lookUp(runs[0] as AgentRun);
    expect(asked()).toEqual([]);
  });

  it("still gets an answer when nothing was found", async () => {
    found = [];
    runs = [run("a", "Search: x")];
    await lookUp(runs[0] as AgentRun);
    expect(asked()[0].prompt).toContain("It found no page that it could read");
  });
});
