/** What the sky shows: the hour and the weather, as plain numbers. */
import type { Place, Weather } from "../../lib/commands/newtab";
import { type Moon, moonAt, type Sun, sunAt, sunByClock } from "./sun";

export type Kind = "clear" | "cloudy" | "overcast" | "fog" | "rain" | "heavy" | "snow" | "thunder";

export interface Scene {
  sun: Sun;
  moon: Moon;
  kind: Kind;
  /** How much of the sky is closed, 0 to 1. */
  cover: number;
  /** How dark the cloud is, 0 to 1. */
  gloom: number;
  falls: "rain" | "snow" | null;
  /** How much of it falls, 0 to 1. */
  amount: number;
  /** Metres a second. */
  wind: number;
  /** South of the equator the moon is seen the other way up. */
  south: boolean;
}

const KINDS: Record<Kind, Pick<Scene, "cover" | "gloom" | "falls" | "amount">> = {
  clear: { cover: 0, gloom: 0, falls: null, amount: 0 },
  cloudy: { cover: 0.42, gloom: 0, falls: null, amount: 0 },
  overcast: { cover: 1, gloom: 0.08, falls: null, amount: 0 },
  fog: { cover: 1, gloom: 0, falls: null, amount: 0 },
  rain: { cover: 1, gloom: 0.6, falls: "rain", amount: 0.4 },
  heavy: { cover: 1, gloom: 0.85, falls: "rain", amount: 1 },
  snow: { cover: 1, gloom: 0.25, falls: "snow", amount: 0.7 },
  thunder: { cover: 1, gloom: 1, falls: "rain", amount: 0.8 },
};

/** The WMO weather codes, as the widget reads them. */
export function kindOf(code: number): Kind {
  if (code <= 1) return "clear";
  if (code === 2) return "cloudy";
  if (code === 3) return "overcast";
  if (code === 45 || code === 48) return "fog";
  if (code === 65 || code === 67 || code === 82) return "heavy";
  if ((code >= 51 && code <= 66) || code === 80 || code === 81) return "rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 95 && code <= 99) return "thunder";
  return "cloudy";
}

/** How long the last known weather still stands when no newer can be had. */
export const STILL_GOOD = 3 * 3_600_000;

/** What the sky needs of a forecast. */
export interface Now {
  kind: Kind;
  wind: number;
}

export function weatherNow(weather: Weather | null, fahrenheit: boolean, time: number): Now | null {
  if (!weather || time - weather.fetchedAt > STILL_GOOD) return null;
  // The forecast gives km/h, or mph with Fahrenheit.
  return { kind: kindOf(weather.code), wind: weather.wind * (fahrenheit ? 0.447 : 0.278) };
}

const BREEZE = 2;
/** High enough that no part of the morning is left in the light. */
const NOON: Sun = { altitude: 45, rising: false };

export interface Wanted {
  time: number;
  place: Place | null;
  weather: Now | null;
  /** The sky of a fine day, whatever the hour. */
  alwaysDay?: boolean;
  /** A Christmas theme is worn: gentle snow, whatever the weather. */
  festive?: boolean;
}

export function sceneFor({ time, place, weather, alwaysDay, festive }: Wanted): Scene {
  const byHour = place ? sunAt(time, place.latitude, place.longitude) : sunByClock(time);
  const kind = alwaysDay ? "clear" : (weather?.kind ?? "clear");
  const scene: Scene = {
    ...KINDS[kind],
    sun: alwaysDay ? NOON : byHour,
    moon: moonAt(time),
    kind,
    wind: alwaysDay ? BREEZE : Math.min(25, Math.max(0, weather?.wind ?? BREEZE)),
    south: (place?.latitude ?? 1) < 0,
  };
  if (!festive) return scene;
  return {
    ...scene,
    kind: "snow",
    falls: "snow",
    amount: 0.35,
    gloom: Math.min(scene.gloom, 0.3),
    wind: Math.min(scene.wind, 4),
  };
}
