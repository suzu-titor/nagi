// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { call } from "../../lib/ipc";
import { preparePrompts } from "./prompts";
import type { Chosen } from "./start";

vi.mock("../../lib/ipc", () => ({ call: vi.fn() }));
vi.mock("../conversation/state", () => ({
  chosenProvider: () => ({ id: "claude" }),
  draft: () => ({ left: ["removed"] }),
  runs: () =>
    ["first", "removed", "last"].map((text) => ({
      id: text,
      provider: "claude",
      text,
      transcript: ["a reply"],
    })),
}));
const plan: Chosen = {
  kind: "research",
  text: "research frogs",
  topic: "frogs",
  name: "",
  next: null,
  into: null,
  items: [{ kind: "note", id: "a", title: "A title", content: "page body", sources: [] }],
};
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("sends only earlier questions and attachment titles, falling back at twenty seconds", async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  vi.mocked(call).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ kind: "research", title: "Late", prompt: "Too late" });
      }),
  );
  const sent = preparePrompts(plan)();
  expect(call).toHaveBeenCalledWith("agent_prompts", {
    provider: "claude",
    kind: "research",
    words: "research frogs",
    earlier: ["last", "first"],
    titles: ["A title"],
  });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await sent).toEqual(plan);
  finish();
  expect(await sent).toEqual(plan);
  expect(call).toHaveBeenCalledTimes(1);
});
it("keeps a generated address out of the pages to open", async () => {
  vi.mocked(call).mockResolvedValueOnce({
    kind: "research",
    title: "Frogs",
    prompt: "Open https://other.example",
  });
  expect(await preparePrompts(plan)()).toEqual(plan);
});

it("ignores a change of kind or an unavailable provider", async () => {
  vi.mocked(call)
    .mockResolvedValueOnce({ kind: "build", title: "Game", prompt: "Build a game" })
    .mockRejectedValueOnce(new Error());
  expect(await preparePrompts(plan)()).toEqual(plan);
  expect(await preparePrompts(plan)()).toEqual(plan);
});
