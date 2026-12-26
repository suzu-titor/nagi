import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { onFirstPicture } from "./first-picture";

let report: (names: string[]) => void;
beforeEach(() => {
  vi.useFakeTimers();
  class Observer {
    static supportedEntryTypes = ["paint"];
    constructor(heard: (seen: { getEntriesByName: (name: string) => string[] }) => void) {
      report = (names) => heard({ getEntriesByName: (name) => names.filter((n) => n === name) });
    }
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal("PerformanceObserver", Observer);
  vi.stubGlobal("requestAnimationFrame", (next: () => void) => setTimeout(next, 16));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("waits until the first picture with something in it has been passed on, and tells once", () => {
  const then = vi.fn();
  onFirstPicture(then);
  report(["first-paint"]);
  expect(then).not.toHaveBeenCalled();
  report(["first-contentful-paint"]);
  expect(then).not.toHaveBeenCalled();
  vi.advanceTimersByTime(100);
  expect(then).toHaveBeenCalledTimes(1);
  vi.runAllTimers();
  expect(then).toHaveBeenCalledTimes(1);
});

it("does not wait for ever for a picture that is never reported", () => {
  const then = vi.fn();
  onFirstPicture(then);
  vi.runAllTimers();
  expect(then).toHaveBeenCalledTimes(1);
});
