import type { Place } from "../commands/newtab";
import { field, oneOf } from "./fill";

/** What the start screen shows behind the greeting. "sky" follows the time and the weather. */
export const GREETINGS = ["sky", "time", "day", "plain"] as const;
export type GreetingSky = (typeof GREETINGS)[number];

export interface SkyPrefs {
  /** Chosen in Settings, for when the weather widget has none. */
  place: Place | null;
  /** The day the Christmas theme was last offered, "2026-12-25", or null. */
  offered: string | null;
  /** Said no to that for good. */
  noOffers: boolean;
}

export const SKY: SkyPrefs = { place: null, offered: null, noOffers: false };

export function readPlace(saved: unknown): Place | null {
  const [name, latitude, longitude] = ["name", "latitude", "longitude"].map((k) => field(saved, k));
  const area = field(saved, "area");
  return typeof name === "string" && typeof latitude === "number" && typeof longitude === "number"
    ? { name, latitude, longitude, area: typeof area === "string" ? area : "" }
    : null;
}

export function normalizeSky(saved: unknown): SkyPrefs {
  const offered = field(saved, "offered");
  return {
    place: readPlace(field(saved, "place")),
    offered: typeof offered === "string" && /^\d{4}-\d\d-\d\d$/.test(offered) ? offered : null,
    noOffers: field(saved, "noOffers") === true,
  };
}

export const greetingSky = (saved: unknown): GreetingSky => oneOf(GREETINGS, saved, "sky");
