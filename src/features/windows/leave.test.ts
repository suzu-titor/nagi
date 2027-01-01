// @vitest-environment jsdom
/** A window closes once it has saved, and asks instead of waiting for ever. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { call } from "../../lib/ipc";
import { goAway } from "./leave";

const saving = vi.hoisted(() => ({ done: Promise.resolve() as Promise<unknown> }));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(async () => null),
  on: vi.fn(async () => () => {}),
}));
vi.mock("../../lib/flush", async (original) => ({
  ...(await original<typeof import("../../lib/flush")>()),
  flushAll: () => saving.done,
}));
const calls = () => vi.mocked(call).mock.calls.filter(([name]) => name.startsWith("window_"));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.mocked(call).mockClear();
});

it("says that it saves, and then that it is done", async () => {
  saving.done = Promise.resolve();
  expect(await goAway(true, 7)).toBe(0);
  expect(calls()).toEqual([
    ["window_saving", { attempt: 7 }],
    ["window_leave", { stay: false, attempt: 7 }],
  ]);
});

it("stays and asks when saving takes too long", async () => {
  saving.done = new Promise(() => {});
  const left = goAway(true, 8);
  await vi.advanceTimersByTimeAsync(9000);
  expect(await left).toBe(1);
  expect(calls().at(-1)).toEqual(["window_leave", { stay: true, attempt: 8 }]);
});
