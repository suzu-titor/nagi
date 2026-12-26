/** The colours of the map, from the theme that is worn now, and the light around a page. */
import type { CoverColor } from "../../../../lib/contracts";
import { COLOURS } from "../choices";

type Rgb = [number, number, number];

export interface Lamp {
  core: string;
  /** Its edge, so that a pale cover is still seen on a pale page. */
  rim: string;
  /** The glow around it and its reflection on the water below. */
  glow: HTMLCanvasElement | null;
}
export interface Paint {
  dark: boolean;
  ink: string;
  quiet: string;
  focus: string;
  font: string;
  lamps: Record<CoverColor, Lamp>;
}

const hex = (color: string): Rgb | null => {
  const long = /^#([0-9a-f]{6})/i.exec(color.trim())?.[1];
  const short = /^#([0-9a-f]{3})$/i.exec(color.trim())?.[1]?.replace(/./g, "$&$&");
  const all = long ?? short;
  return all ? ([0, 2, 4].map((at) => Number.parseInt(all.slice(at, at + 2), 16)) as Rgb) : null;
};
const mix = (a: Rgb, b: Rgb, part: number) =>
  a.map((v, at) => Math.round(v + ((b[at] as number) - v) * part)) as Rgb;
const css = (c: Rgb, alpha = 1) => `rgb(${c.join(" ")} / ${alpha})`;
const bright = ([r, g, b]: Rgb) => (0.299 * r + 0.587 * g + 0.114 * b) / 255;

/** The picture of a glow: its light has a radius of 1 and stands at 6, 6. */
export const GLOW = { width: 12, height: 14.5, at: 6 };
const SCALE = 12;
/** How far below the light, half of the width, and how far aside. */
const STROKES = [
  [2, 0.62, 0],
  [2.9, 0.95, 0.12],
  [3.7, 0.55, -0.2],
  [4.8, 1.05, 0.05],
  [6, 0.5, 0.3],
  [7.3, 0.8, -0.1],
] as const;

/** Calm water breaks a light into short strokes, each fainter than the last. */
function glowOf(color: Rgb, dark: boolean): HTMLCanvasElement | null {
  const made = document.createElement("canvas");
  made.width = GLOW.width * SCALE;
  made.height = GLOW.height * SCALE;
  const on = made.getContext("2d");
  if (!on) return null;
  on.scale(SCALE, SCALE);
  const halo = on.createRadialGradient(GLOW.at, GLOW.at, 0.6, GLOW.at, GLOW.at, GLOW.at);
  halo.addColorStop(0, css(color, dark ? 0.42 : 0.12));
  halo.addColorStop(0.35, css(color, dark ? 0.12 : 0.03));
  halo.addColorStop(1, css(color, 0));
  on.fillStyle = halo;
  on.fillRect(0, 0, GLOW.width, GLOW.at * 2);
  STROKES.forEach(([y, half, aside], at) => {
    on.fillStyle = css(color, (dark ? 0.42 : 0.3) * (1 - at / STROKES.length) ** 1.3);
    on.beginPath();
    on.ellipse(GLOW.at + aside, GLOW.at + y, half, 0.24, 0, 0, Math.PI * 2);
    on.fill();
  });
  return made;
}

export function readPaint(): Paint {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => style.getPropertyValue(name).trim();
  const surface = hex(read("--surface")) ?? [250, 250, 249];
  const dark = bright(surface) < 0.5;
  // The person's own system colours stand above the theme.
  const forced = typeof matchMedia === "function" && matchMedia("(forced-colors: active)").matches;
  const lamps = Object.fromEntries(
    COLOURS.map(({ value }) => {
      const cover = hex(read(`--cover-${value}`)) ?? [128, 128, 128];
      const lamp: Lamp = {
        core: css(dark ? mix(cover, [255, 250, 240], 0.34) : cover),
        rim: css(mix(cover, dark ? [255, 255, 255] : [0, 0, 0], dark ? 0.5 : 0.3)),
        glow: forced ? null : glowOf(dark ? mix(cover, [255, 250, 240], 0.12) : cover, dark),
      };
      return [value, lamp];
    }),
  ) as Record<CoverColor, Lamp>;
  return {
    dark,
    ink: forced ? "CanvasText" : read("--ink") || "#181818",
    quiet: forced ? "CanvasText" : read("--ink-2") || "#444443",
    focus: forced ? "Highlight" : read("--focus") || "#808080",
    font: `450 14px ${read("--font-serif") || "Georgia, serif"}`,
    lamps,
  };
}
