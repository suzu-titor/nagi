import { describe, expect, it } from "vitest";
import type { Weather } from "../../lib/commands/newtab";
import { kindOf, STILL_GOOD, sceneFor, weatherNow } from "./scene";

const NOON = Date.parse("2026-12-25T12:00Z");
const place = { name: "Greenwich", area: "", latitude: 51.5, longitude: 0 };
const weather = (code: number, wind = 18): Weather => ({
  ...{ temperature: 1, feelsLike: 0, humidity: 80, isDay: true, days: [], problem: null },
  ...{ code, wind, fetchedAt: NOON },
});

describe("what the sky shows", () => {
  it("reads every weather code Open-Meteo sends", () => {
    const kinds = {
      ...{ 0: "clear", 1: "clear", 2: "cloudy", 3: "overcast", 45: "fog", 48: "fog" },
      ...{ 51: "rain", 53: "rain", 55: "rain", 56: "rain", 57: "rain", 61: "rain", 63: "rain" },
      ...{ 65: "heavy", 66: "rain", 67: "heavy", 80: "rain", 81: "rain", 82: "heavy" },
      ...{ 71: "snow", 73: "snow", 75: "snow", 77: "snow", 85: "snow", 86: "snow" },
      ...{ 95: "thunder", 96: "thunder", 99: "thunder" },
    };
    for (const [code, kind] of Object.entries(kinds)) expect(kindOf(Number(code)), code).toBe(kind);
  });

  it("keeps the last known weather for three hours and then clears up", () => {
    const old = { ...weather(63), problem: "Couldn't reach Open-Meteo." };
    expect(weatherNow(old, false, NOON + STILL_GOOD)?.kind).toBe("rain");
    expect(weatherNow(old, false, NOON + STILL_GOOD + 1)).toBeNull();
    expect(weatherNow(null, false, NOON)).toBeNull();
    expect(sceneFor({ time: NOON, place, weather: null })).toMatchObject({
      ...{ kind: "clear", falls: null, cover: 0 },
    });
  });

  it("takes the wind from either unit", () => {
    expect(weatherNow(weather(61, 36), false, NOON)?.wind).toBeCloseTo(10, 0);
    expect(weatherNow(weather(61, 22.4), true, NOON)?.wind).toBeCloseTo(10, 0);
  });

  it("follows the place's own sun, not the computer's clock", () => {
    const there = { ...place, longitude: 180 };
    expect(sceneFor({ time: NOON, place, weather: null }).sun.altitude).toBeGreaterThan(10);
    expect(sceneFor({ time: NOON, place: there, weather: null }).sun.altitude).toBeLessThan(-30);
  });

  it("is always a fine day for those who chose it", () => {
    const night = {
      time: NOON + 12 * 3_600_000,
      place,
      weather: { kind: "heavy", wind: 9 },
    } as const;
    expect(sceneFor({ ...night, alwaysDay: true })).toMatchObject({
      ...{ kind: "clear", sun: { altitude: 45 }, falls: null },
    });
  });

  it("snows gently over a Christmas theme, whatever the weather", () => {
    for (const kind of ["clear", "rain", "thunder", "fog"] as const) {
      const scene = sceneFor({ time: NOON, place, weather: { kind, wind: 20 }, festive: true });
      expect(scene, kind).toMatchObject({ falls: "snow", amount: 0.35 });
      expect(scene.wind).toBeLessThanOrEqual(4);
    }
  });
});
