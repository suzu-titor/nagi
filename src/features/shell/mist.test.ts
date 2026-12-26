import { expect, it } from "vitest";
import { busiest, dayWords, ownerOf, ridge, spots, stoppedWords } from "./mist";

const days = (...counts: number[]) =>
  counts.map((stopped, i) => ({ day: `2026-12-${String(i + 1).padStart(2, "0")}`, stopped }));

it("draws every day at its own height and nothing beyond them", () => {
  const at = spots(days(0, 10, 0, 4, 4), 400, 100);
  expect(at.map((p) => p.y)).toEqual([100, 0, 100, 60, 60]);
  const path = ridge(at);
  // Every number after a comma-less "x y" pair is a height. None leaves the plot.
  const heights = [...path.matchAll(/[\d.-]+ ([\d.-]+)/g)].map((m) => Number(m[1]));
  expect(Math.min(...heights)).toBe(0);
  expect(Math.max(...heights)).toBe(100);
  expect(ridge([])).toBe("");
});

it("lies flat while nothing was stopped, and has no busiest day", () => {
  expect(spots(days(0, 0), 10, 50).every((p) => p.y === 50)).toBe(true);
  expect(busiest(days(0, 0))).toBeNull();
  expect(busiest(days(3, 9, 9, 1))).toBe(2);
});

it("names owners only from its own list", () => {
  expect(ownerOf("doubleclick.net")).toBe("Google");
  expect(ownerOf("tracker.example")).toBeUndefined();
  expect(ownerOf("constructor")).toBeUndefined();
});

it("counts in words", () => {
  expect(stoppedWords(1)).toBe("1 ad or tracker");
  expect(stoppedWords(0)).toBe("0 ads and trackers");
  expect(dayWords("2026-12-26", "2026-12-26")).toBe("today");
});
