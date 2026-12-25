import { describe, expect, it } from "vitest";
import { moonAt, sunAt, sunByClock } from "./sun";

/** The height of the sun's centre as its edge meets the horizon. */
const EDGE = -0.833;

describe("the sun", () => {
  it.each([
    // Greenwich at the equinox and both solstices, from the almanac, to the minute.
    ["Greenwich, June", "2026-06-21T03:43Z", "2026-06-21T20:21Z", 51.48, 0],
    ["Greenwich, December", "2026-12-21T08:04Z", "2026-12-21T15:53Z", 51.48, 0],
    ["Sydney, December", "2026-12-21T18:41Z", "2026-12-21T09:05Z", -33.87, 151.21],
  ])("rises and sets when it should: %s", (_name, rise, set, latitude, longitude) => {
    const up = sunAt(Date.parse(rise), latitude, longitude);
    const down = sunAt(Date.parse(set), latitude, longitude);
    expect(Math.abs(up.altitude - EDGE)).toBeLessThan(0.5);
    expect(Math.abs(down.altitude - EDGE)).toBeLessThan(0.5);
    expect([up.rising, down.rising]).toEqual([true, false]);
  });

  it("does not set in a northern summer night, and does not rise in winter", () => {
    expect(sunAt(Date.parse("2026-06-21T22:40Z"), 69.65, 18.96).altitude).toBeGreaterThan(0);
    expect(sunAt(Date.parse("2026-12-21T10:45Z"), 69.65, 18.96).altitude).toBeLessThan(0);
  });

  it("goes by the clock and the season without a place", () => {
    const at = (month: number, hour: number) =>
      sunByClock(new Date(2026, month, 21, hour).getTime()).altitude;
    expect(at(2, 12)).toBeGreaterThan(40);
    expect(at(2, 0)).toBeLessThan(-30);
    // Seven in the evening: still light in one season, dark in the other.
    expect(Math.sign(at(5, 19))).not.toBe(Math.sign(at(11, 19)));
  });
});

describe("the moon", () => {
  it("is new and full when it was eclipsed or eclipsed the sun", () => {
    for (const day of ["2024-04-08T18:21Z", "2026-08-12T17:37Z", "2027-08-02T10:05Z"]) {
      expect(moonAt(Date.parse(day)).lit, day).toBeLessThan(0.002);
    }
    for (const day of ["2025-03-14T06:55Z", "2026-03-03T11:38Z", "2025-09-07T18:09Z"]) {
      expect(moonAt(Date.parse(day)).lit, day).toBeGreaterThan(0.998);
    }
  });

  it("waxes before it is full and wanes after", () => {
    const full = Date.parse("2026-03-03T11:38Z");
    const week = 7 * 86_400_000;
    expect(moonAt(full - week).phase).toBeCloseTo(0.25, 1);
    expect(moonAt(full + week).phase).toBeCloseTo(0.75, 1);
  });
});
