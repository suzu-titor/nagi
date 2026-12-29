// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setRuntime } from "../../lib/app-state";
import type { TabRuntime } from "../../lib/contracts";
import { markUp, pageThere } from "./places";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  markUp("tab", false);
  setRuntime("tab", undefined as never);
  vi.useRealTimers();
});

const drawn = (is: boolean) => setRuntime("tab", { id: "tab", drawn: is } as TabRuntime);
const settled = async (work: Promise<void>, ms: number) => {
  let done = false;
  void work.then(() => {
    done = true;
  });
  await vi.advanceTimersByTimeAsync(ms);
  return done;
};

it("does not keep a window waiting for a page that has nothing to show", async () => {
  expect(await settled(pageThere(null), 0)).toBe(true);
  expect(await settled(pageThere("tab"), 0)).toBe(true);
  drawn(false);
  expect(await settled(pageThere("tab"), 0)).toBe(true);
});

it("waits for a drawn page to be up, and not for ever", async () => {
  drawn(true);
  const there = pageThere("tab");
  expect(await settled(there, 300)).toBe(false);
  markUp("tab", true);
  expect(await settled(there, 100)).toBe(true);
  markUp("tab", false);
  expect(await settled(pageThere("tab"), 1000)).toBe(true);
});
