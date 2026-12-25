/**
 * The colours of a scene. A handful of skies are written down, each for one height of the
 * sun, and every other moment lies between two of them. Whatever comes out is then moved,
 * only as far as it must be, until the words on it read at 4.5:1.
 */
import { contrast, isLight, mix } from "../../lib/colour";
import { PAGE_INKS, pageInk, type Theme } from "../../lib/theme";
import { NAGI_LIGHT } from "../themes/presets";
import type { Scene } from "./scene";

/** Where the sky's colours sit, from the top down. The page itself is at 1. */
export const STOPS = [0, 0.42, 0.74, 0.9] as const;
/** Where a cloud's colours sit, from its shadow to its lit edge. */
export const SHADES = [0, 0.25, 0.45, 0.62, 0.8, 1] as const;

export type Tone = "light" | "dark";
type Sky = readonly [string, string, string, string];
type Cloud = readonly [string, string, string, string, string, string];
interface Hour {
  /** The height of the sun these belong to. */
  at: number;
  sky: Sky;
  cloud: Cloud;
}

/** The sun this far down is where dark words give way to light ones. */
export const NIGHTFALL = -3;

const DAY_SKY: Sky = ["#3b8ceb", "#74b3ef", "#bfdcf2", "#e6edef"];
const DAY_CLOUD: Cloud = ["#8ba0db", "#acbbe7", "#d0d6ee", "#eeebea", "#fef7e5", "#fffdf3"];

/** Under dark words. Dawn is cool and rosy, dusk is warm. */
const LIGHT: Record<"dawn" | "dusk", readonly Hour[]> = {
  dawn: [
    {
      at: -3,
      sky: ["#8794c4", "#b3abcf", "#e2bfcb", "#f3d5cb"],
      cloud: ["#8587b8", "#a39cc6", "#c5b0ce", "#e2c3cf", "#f3d6d0", "#fae7dc"],
    },
    {
      at: 2,
      sky: ["#7ba6dc", "#b3c0e2", "#efcdd2", "#fbe3d0"],
      cloud: ["#9698c9", "#b6b0d6", "#d9c4d8", "#f1d6d3", "#fde6d0", "#fff4e2"],
    },
    { at: 14, sky: DAY_SKY, cloud: DAY_CLOUD },
  ],
  dusk: [
    {
      at: -3,
      sky: ["#7f86b4", "#b397b4", "#e5a793", "#f3c08f"],
      cloud: ["#7a6f9d", "#9f82a6", "#c998a3", "#e6af9a", "#f5c795", "#fbdda9"],
    },
    {
      at: 2,
      sky: ["#6f9cd3", "#b0b8d6", "#f3c6a6", "#fbd99c"],
      cloud: ["#8d85b4", "#b39cbb", "#dcb3b0", "#f3c8a4", "#fddca4", "#fff0c9"],
    },
    { at: 14, sky: DAY_SKY, cloud: DAY_CLOUD },
  ],
};

/** Under light words: every night, and the whole day of a dark theme. */
const NIGHT: Hour = {
  at: -14,
  sky: ["#060a17", "#0b1326", "#131d33", "#1b2536"],
  cloud: ["#0f1628", "#182138", "#25304c", "#364363", "#54627f", "#8490a6"],
};
const LATE: Hour = {
  at: -8,
  sky: ["#0a1230", "#17224a", "#2c305a", "#393a56"],
  cloud: ["#191e3c", "#282c52", "#3e3d66", "#585174", "#7a6c86", "#a38f9c"],
};
const DARK: Record<"dawn" | "dusk", readonly Hour[]> = {
  dawn: [
    NIGHT,
    LATE,
    {
      at: -3,
      sky: ["#14264f", "#2f3d6e", "#55507c", "#6b5a78"],
      cloud: ["#262c54", "#3d4170", "#5f5987", "#84749a", "#b096ab", "#d6bcc2"],
    },
    {
      at: 2,
      sky: ["#163463", "#34507f", "#5d6088", "#75647f"],
      cloud: ["#2e3a66", "#4b5585", "#75739e", "#a48fae", "#d0b1ba", "#ecd3cb"],
    },
    {
      at: 14,
      sky: ["#123a69", "#205489", "#35688f", "#436d86"],
      cloud: ["#33557f", "#54789f", "#7f9dbb", "#a9bccd", "#cdd5d9", "#e6e6e0"],
    },
  ],
  dusk: [
    NIGHT,
    LATE,
    {
      at: -3,
      sky: ["#101f49", "#2d3363", "#5a4668", "#754e58"],
      cloud: ["#232a4e", "#3b3a63", "#5f5074", "#8a687f", "#b98a86", "#dcb494"],
    },
    {
      at: 2,
      sky: ["#152d5a", "#3a4370", "#6d5169", "#87594f"],
      cloud: ["#2c3158", "#4c456f", "#77597a", "#a87378", "#d99c7c", "#f2c795"],
    },
    {
      at: 14,
      sky: ["#123a69", "#205489", "#35688f", "#436d86"],
      cloud: ["#33557f", "#54789f", "#7f9dbb", "#a9bccd", "#cdd5d9", "#e6e6e0"],
    },
  ],
};

/** A closed sky, thin cloud first and a storm second. */
interface Closed {
  sky: [Sky, Sky];
  cloud: [Cloud, Cloud];
}
const CLOSED_DAY: Closed = {
  sky: [
    ["#9fb0bf", "#b4c0ca", "#cbd2d5", "#dcdfdc"],
    ["#7f8d9b", "#8d9aa6", "#a6b0b6", "#c4cac9"],
  ],
  cloud: [
    ["#8b9aab", "#9eacba", "#b3bec8", "#c8d0d5", "#dadfdf", "#ebecea"],
    ["#67737f", "#76828e", "#8a959f", "#a0a9b0", "#b7bdc1", "#cdd1d1"],
  ],
};
const CLOSED_DIM: Closed = {
  sky: [
    ["#2b3d4f", "#3a4d5e", "#4a5b68", "#535f66"],
    ["#19232f", "#25313d", "#333f49", "#3e484f"],
  ],
  cloud: [
    ["#253443", "#334454", "#445667", "#576979", "#6d7d8a", "#84919b"],
    ["#141c26", "#1e2934", "#2c3843", "#3c4853", "#4e5a64", "#636e76"],
  ],
};
const CLOSED_NIGHT: Closed = {
  sky: [
    ["#0c121d", "#131b28", "#1b2431", "#222b35"],
    ["#080c14", "#0e141d", "#151c26", "#1c232c"],
  ],
  cloud: [
    ["#0a0f19", "#111825", "#1a2331", "#252f3e", "#323d4c", "#434e5c"],
    ["#06090f", "#0c1119", "#131a23", "#1c242e", "#28313b", "#363f49"],
  ],
};
/** Fog has no top and no bottom: one pale breath, brighter where the light is. */
const FOG: Record<"day" | "dim" | "night", Sky> = {
  day: ["#b9c3c9", "#c9d0d3", "#d8dcda", "#e4e5e0"],
  dim: ["#33424e", "#414f59", "#4e5a61", "#566065"],
  night: ["#141b25", "#1c242e", "#252d36", "#2b333a"],
};

const clamp = (v: number) => Math.min(1, Math.max(0, v));
export const smooth = (low: number, high: number, v: number) => {
  const t = clamp((v - low) / (high - low));
  return t * t * (3 - 2 * t);
};

const blend = <T extends readonly string[]>(a: T, b: T, by: number): T =>
  a.map((c, i) => mix(c, b[i] as string, by)) as unknown as T;

function between(hours: readonly Hour[], altitude: number): Pick<Hour, "sky" | "cloud"> {
  const after = hours.findIndex((h) => h.at >= altitude);
  if (after === 0) return hours[0] as Hour;
  if (after < 0) return hours.at(-1) as Hour;
  const [a, b] = [hours[after - 1] as Hour, hours[after] as Hour];
  const by = (altitude - a.at) / (b.at - a.at);
  return { sky: blend(a.sky, b.sky, by), cloud: blend(a.cloud, b.cloud, by) };
}

/** The theme's own picture of a sky, read off where ours has its colours. */
function ownSky(theme: Theme): Sky | null {
  const own = theme.backdrop;
  if (!own.length) return null;
  const all = [...own, theme.colors.page];
  const places = all.map((_, i) => (i === own.length ? 1 : (i * 0.8) / own.length));
  return STOPS.map((stop) => {
    const next = places.findIndex((p) => p >= stop);
    if (next <= 0) return all[0] as string;
    const [from, to] = [places[next - 1] as number, places[next] as number];
    return mix(all[next - 1] as string, all[next] as string, (stop - from) / (to - from));
  }) as unknown as Sky;
}

/** The same colour, as deep as a night needs. */
const deep = (colour: string) => mix(colour, "#05070d", isLight(colour) ? 0.84 : 0.3);

/** Moved towards black or white until the ink reads on it, with a little to spare. */
function under(ink: string, colour: string): string {
  const end = isLight(ink) ? "#000000" : "#ffffff";
  let by = 0;
  while (by < 1 && contrast(ink, mix(colour, end, by)) < 4.7) by += 0.02;
  return by ? mix(colour, end, Math.min(1, by)) : colour;
}

/** A whole cloud moved into the sky behind it, just until the ink reads on all of its shades. */
function sunk(ink: string, cloud: Cloud, into: string): Cloud {
  const end = under(ink, into);
  let by = 0;
  const at = () => cloud.map((c) => mix(c, end, by)) as unknown as Cloud;
  while (by < 1 && at().some((c) => contrast(ink, c) < 4.6)) by += 0.02;
  return at();
}

export interface SkyPaint {
  tone: Tone;
  ink: string;
  /** From the top down, at STOPS. */
  sky: Sky;
  /** What the sky eases into. */
  page: string;
  /** What a button on the sky is filled with. */
  field: string;
  /** For the bank at the right, which no words lie on. */
  bank: Cloud;
  /** For the deck across the whole sky, which every word lies on. */
  deck: Cloud;
  /** What falls, as it is mixed into what is behind it. */
  falling: { color: string; alpha: number };
  stars: number;
  moon: number;
  /** The last warmth low in the sky at the side of the bank. */
  glow: { color: string; alpha: number };
}

/** True when a light theme's start screen puts its night things on. */
export const isDark = (scene: Scene) => scene.sun.altitude < NIGHTFALL;

/**
 * @param theme what the page under the sky wears now, which is a dark theme at night
 * @param day   the theme the person wears by day, whose colours tint the sky
 */
export function skyPaint(scene: Scene, theme: Theme, day: Theme = theme): SkyPaint {
  const { altitude, rising } = scene.sun;
  const own = ownSky(day);
  const themeInk = pageInk([theme.colors.page, ...theme.backdrop]);
  const dark = theme.base === "dark" ? themeInk !== PAGE_INKS.dark : themeInk === PAGE_INKS.light;
  const ink = dark ? PAGE_INKS.light : PAGE_INKS.dark;
  const side = rising ? "dawn" : "dusk";

  // A clear sky for this height of the sun, in the theme's own colours where it has some.
  const hour = between((dark ? DARK : LIGHT)[side], altitude);
  let sky = hour.sky;
  if (own) {
    const night = own.map(deep) as unknown as Sky;
    const high = smooth(0, 14, altitude);
    if (!dark) sky = blend(sky, own, 0.35 + 0.65 * high);
    else if (day.base === "dark") sky = blend(sky, blend(night, own, high), 0.45);
    else sky = blend(sky, night, 0.3);
  } else if (!dark && day.colors.page !== NAGI_LIGHT.colors.page) {
    // A theme with no picture of its own is plain paper: the sky is a thin wash on it.
    sky = blend(sky, STOPS.map(() => theme.colors.page) as unknown as Sky, 0.45);
  }

  // Closed over, by day, in the dimmer day of a dark theme, and by night.
  const light = smooth(-12, 5, altitude);
  const closed = (pick: (from: Closed) => [Sky, Sky] | [Cloud, Cloud]) => {
    const at = (from: Closed) => {
      const [thin, storm] = pick(from) as [readonly string[], readonly string[]];
      return blend(thin, storm, scene.gloom);
    };
    return dark ? blend(at(CLOSED_NIGHT), at(CLOSED_DIM), light) : at(CLOSED_DAY);
  };
  let grey = closed((c) => c.sky) as unknown as Sky;
  if (scene.kind === "fog") grey = dark ? blend(FOG.night, FOG.dim, light) : FOG.day;
  // Low sun still warms the underside of a grey sky a little.
  const low = smooth(-9, 0, altitude) * (1 - smooth(4, 13, altitude));
  grey = blend(grey, sky, 0.08 + 0.2 * low * (1 - scene.gloom));
  const cover = smooth(0.25, 1, scene.cover);
  sky = blend(sky, grey, cover);

  const greyCloud = blend(
    closed((c) => c.cloud) as unknown as Cloud,
    hour.cloud,
    0.06 + 0.2 * low * (1 - scene.gloom),
  );
  const tinted = own
    ? (hour.cloud.map((c, i) =>
        mix(c, own[i < 3 ? 0 : 1] as string, dark ? 0.1 : 0.16),
      ) as unknown as Cloud)
    : hour.cloud;
  const bank = blend(tinted, greyCloud, cover);

  // The last of it leans to the page, and a page without a picture of its own leans to the
  // night above it, so a blue night does not end at a line on brown ground.
  const dusk = 1 - smooth(-3, 10, altitude);
  const page =
    dark && !theme.backdrop.length
      ? mix(theme.colors.page, sky[1], 0.16 + 0.26 * dusk)
      : theme.colors.page;
  if (dark) sky = [sky[0], sky[1], sky[2], mix(sky[3], page, 0.35)];

  const reads = <T extends readonly string[]>(colours: T): T =>
    colours.map((c) => under(ink, c)) as unknown as T;
  const settled = reads(sky);
  /** A little lighter than the sky, or smoked where that would drown the words. */
  const lighter = (alpha: number) =>
    settled.every((c) => contrast(ink, mix(c, "#ffffff", alpha)) >= 4.5);
  const field = !dark
    ? "rgb(255 255 255 / 0.62)"
    : lighter(0.12)
      ? "rgb(255 255 255 / 0.12)"
      : "rgb(4 8 16 / 0.3)";
  const veil = scene.kind === "fog" ? 0.6 : 0;
  const night = 1 - smooth(-12, -5, altitude);
  const open = 1 - smooth(0.3, 0.95, scene.cover);
  return {
    tone: dark ? "dark" : "light",
    ink,
    sky: settled,
    field,
    page,
    bank: veil
      ? blend(bank, sky[2] ? (bank.map(() => sky[2]) as unknown as Cloud) : bank, veil)
      : bank,
    deck: sunk(
      ink,
      veil ? blend(bank, bank.map(() => sky[1]) as unknown as Cloud, veil) : bank,
      dark ? sky[1] : "#ffffff",
    ),
    falling:
      scene.falls === "snow"
        ? {
            color: dark ? mix("#ffffff", bank[5], 0.14) : "#ffffff",
            alpha: dark ? 0.74 + 0.16 * light : 0.95,
          }
        : dark
          ? { color: mix("#d7e2ec", bank[4], 0.22), alpha: 0.4 + 0.12 * light }
          : { color: "#4d5f72", alpha: 0.38 },
    stars: night * open,
    moon: (1 - smooth(-9, -2, altitude)) * open,
    glow: {
      color: rising ? (dark ? "#c98f97" : "#ffe3cf") : dark ? "#e08a57" : "#ffd58e",
      alpha:
        smooth(-10, -2, altitude) *
        (1 - smooth(3, 12, altitude)) *
        (1 - scene.cover) *
        (dark ? 0.5 : 0.75),
    },
  };
}

/** Every colour that can lie under words, for the tests and for the new tab's widgets. */
export function underWords(paint: SkyPaint, cover: number): string[] {
  const all = [...paint.sky, paint.page];
  const along = all.slice(1).flatMap((to, i) => {
    const from = all[i] as string;
    return [0, 0.25, 0.5, 0.75, 1].map((s) => mix(from, to, s));
  });
  return cover > 0 ? [...along, ...paint.deck] : along;
}

export const gradient = (paint: SkyPaint): string =>
  `linear-gradient(${STOPS.map((at, i) => `${paint.sky[i]} ${at * 100}%`).join(", ")}, ${paint.page})`;
