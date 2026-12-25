import { describe, expect, it } from "vitest";
import { dayPassed, hourText, monthWeeks, spoken, weekNumber } from "./words";

describe("the time in words", () => {
  it.each([
    [9, 20, "Twenty past nine"],
    [21, 15, "Quarter past nine"],
    [9, 30, "Half past nine"],
    [9, 40, "Twenty to ten"],
    [11, 45, "Quarter to noon"],
    [23, 59, "One minute to midnight"],
    [0, 0, "Midnight"],
    [12, 0, "Noon"],
    [15, 0, "Three o'clock"],
    [0, 21, "Twenty-one minutes past midnight"],
    [12, 5, "Five past noon"],
  ])("says %i:%i", (hour, minute, said) => {
    expect(spoken(hour, minute)).toBe(said);
  });
});

describe("dates for the clock and calendar", () => {
  it("numbers weeks the ISO way", () => {
    expect(weekNumber(new Date(2026, 11, 25))).toBe(52);
    expect(weekNumber(new Date(2027, 0, 1))).toBe(53);
    expect(weekNumber(new Date(2024, 11, 30))).toBe(1);
  });

  it("writes hours for each kind of clock", () => {
    expect([hourText(0, true), hourText(13, true), hourText(9, false)]).toEqual(["12", "1", "09"]);
    expect(dayPassed(new Date(2026, 0, 1, 12))).toBe(0.5);
  });

  it("starts weeks on the day Windows does", () => {
    const monday = monthWeeks(2026, 11, 1);
    expect(monday[0]?.[0]?.date.getDate()).toBe(30);
    expect(monday.flat().filter((d) => d.inMonth)).toHaveLength(31);
    expect(monday.every((w) => w.length === 7 && w[0]?.date.getDay() === 1)).toBe(true);
    const sunday = monthWeeks(2026, 1, 0);
    expect(sunday).toHaveLength(4);
    expect(sunday[0]?.[0]?.date.getDay()).toBe(0);
  });
});
