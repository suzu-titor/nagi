/** Everything a person can choose about the clock, repaired from whatever was saved. */
import { oneOf, textOrNull, within } from "../../lib/prefs/fill";
import { FONTS, type FontId } from "../../lib/prefs/look";

export const PRESETS = ["harbour", "stacked", "dial", "spoken", "daylight", "ledger"] as const;
export type Preset = (typeof PRESETS)[number];
export const PRESET_NAMES: Record<Preset, string> = {
  harbour: "Harbour",
  stacked: "Stacked",
  dial: "Dial",
  spoken: "Spoken",
  daylight: "Daylight",
  ledger: "Ledger",
};
export const DATE_FORMATS = ["long", "short", "numeric", "monthDay"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];
export const PLACES = ["start", "center", "end"] as const;
export type Place = (typeof PLACES)[number];

export interface ClockOptions {
  preset: Preset;
  /** The digital preset to go back to from the dial. */
  digital: Preset;
  /** "preset" keeps the typeface the preset was drawn with. */
  font: FontId | "preset";
  /** 0 keeps the preset's own weight, otherwise 200 to 800. */
  weight: number;
  /** 0.5 to 1.5 times the preset's size, never larger than its place. */
  size: number;
  /** "#rrggbb", or null for the ink of the page. */
  color: string | null;
  opacity: number;
  alignX: Place;
  alignY: Place;
  hours: "system" | "12" | "24";
  seconds: boolean;
  date: boolean;
  dateFormat: DateFormat;
}

export function clockOptions(raw: Record<string, unknown> = {}): ClockOptions {
  const color = textOrNull(raw.color);
  const preset = oneOf(PRESETS, raw.preset, "harbour");
  const digital = oneOf(PRESETS, raw.digital, preset === "dial" ? "harbour" : preset);
  const weight = Number(raw.weight) || 0;
  return {
    preset,
    digital: digital === "dial" ? "harbour" : digital,
    font: oneOf(["preset", ...FONTS], raw.font, "preset"),
    weight: weight ? within(200, 800, Math.round(weight / 100) * 100) : 0,
    size: within(0.5, 1.5, Number(raw.size) || 1),
    color: color && /^#[\da-f]{6}$/i.test(color) ? color : null,
    opacity: within(0.4, 1, Number(raw.opacity) || 1),
    alignX: oneOf(PLACES, raw.alignX, preset === "ledger" ? "start" : "center"),
    alignY: oneOf(PLACES, raw.alignY, "center"),
    hours: oneOf(["system", "12", "24"], raw.hours, "system"),
    seconds: raw.seconds === true,
    date: raw.date !== false,
    dateFormat: oneOf(DATE_FORMATS, raw.dateFormat, "long"),
  };
}

const FORMATS: Record<DateFormat, Intl.DateTimeFormatOptions> = {
  long: { weekday: "long", day: "numeric", month: "long" },
  short: { weekday: "short", day: "numeric", month: "short" },
  numeric: { day: "2-digit", month: "2-digit", year: "numeric" },
  monthDay: { day: "numeric", month: "long" },
};
export const dateText = (date: Date, format: DateFormat): string =>
  date.toLocaleDateString([], FORMATS[format]);
