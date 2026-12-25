/**
 * What lies behind the widgets, and how words stay readable on it. The colours of a
 * gradient or picture are measured, and only as much shade as needed is laid over.
 */
import { contrast, hex, luminance, mix, rgb } from "../../lib/colour";

/** Six of Nagi's own, each after a place and an hour. */
export const GRADIENTS = [
  { name: "Morning fog", colors: ["#d5dde2", "#f4efe6"], angle: 170 },
  { name: "Dune", colors: ["#f0e2c8", "#c79f7d"], angle: 160 },
  { name: "Lagoon", colors: ["#0c3b47", "#2f7d78", "#a8d5c4"], angle: 180 },
  { name: "Plum dusk", colors: ["#241c38", "#6a4466", "#d7967f"], angle: 185 },
  { name: "Moss", colors: ["#1f3226", "#5d744f"], angle: 150 },
  { name: "Night harbour", colors: ["#090f1c", "#1b2b47", "#3f5b73"], angle: 180 },
] as const;

/** Single colours offered beside the person's own. */
export const COLOURS = ["#e9e6df", "#cfd8d3", "#d9cfe0", "#2b2f36", "#20362f", "#3a2a2a"] as const;

export const INKS = { dark: "#141413", light: "#ffffff" } as const;
const LEAST = 4.5;

export const css = (colors: readonly string[], angle: number): string =>
  colors.length > 1
    ? `linear-gradient(${angle}deg, ${colors.join(", ")})`
    : (colors[0] ?? "transparent");

export const brightened = (colour: string, by: number): string =>
  hex(rgb(colour).map((v) => v * by) as [number, number, number]);

/** Points along a gradient. A straight blend can be darker in the middle than at its ends. */
export function samples(colors: readonly string[], steps = 8): string[] {
  if (colors.length < 2) return [...colors];
  return colors.slice(1).flatMap((to, i) => {
    const from = colors[i] as string;
    return Array.from({ length: steps + 1 }, (_, s) => mix(from, to, s / steps));
  });
}

export interface Paint {
  ink: string;
  /** Laid over the backdrop, or null when the words read without it. */
  shade: { color: string; alpha: number } | null;
  /** The colours as they end up under the words. */
  under: string[];
}

const shaded = (colors: string[], color: string, alpha: number) =>
  colors.map((c) => mix(c, color, alpha));

/** The least of `color` over these that lets `ink` read on every one. */
function needed(colors: string[], ink: string, color: string): number {
  const reads = (alpha: number) =>
    shaded(colors, color, alpha).every((c) => contrast(ink, c) >= LEAST);
  if (reads(0)) return 0;
  let [low, high] = [0, 100];
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (reads(middle / 100)) high = middle;
    else low = middle;
  }
  // One step to spare, for the browser's own rounding.
  return Math.min(1, (high + 1) / 100);
}

/** Dark words with light shade, or light words with dark shade, whichever hides less. */
export function paint(colors: string[]): Paint {
  const choices = [
    { ink: INKS.dark, color: "#ffffff" },
    { ink: INKS.light, color: "#000000" },
  ].map((c) => ({ ...c, alpha: needed(colors, c.ink, c.color) }));
  const [first, second] = choices as [(typeof choices)[number], (typeof choices)[number]];
  let best = first.alpha <= second.alpha ? first : second;
  if (first.alpha === 0 && second.alpha === 0) {
    const worst = (ink: string) => Math.min(...colors.map((c) => contrast(ink, c)));
    best = worst(first.ink) >= worst(second.ink) ? first : second;
  }
  return {
    ink: best.ink,
    shade: best.alpha ? { color: best.color, alpha: best.alpha } : null,
    under: shaded(colors, best.color, best.alpha),
  };
}

/**
 * How solid a widget's background must be. What the person chose stands, unless the
 * words would be lost on the half see-through mix; then it is made more solid.
 */
export function solidEnough(chosen: number, ink: string, surface: string, under: string[]): number {
  if (chosen <= 0) return 0;
  let fill = chosen;
  while (fill < 1 && under.some((c) => contrast(ink, mix(c, surface, fill)) < LEAST)) {
    fill = Math.min(1, fill + 0.02);
  }
  return Math.round(fill * 100) / 100;
}

/** A colour the person chose for the large clock figures, moved only if it would be lost. */
export function figures(colour: string, opacity: number, under: string[], least = 3) {
  const seen = (c: string, o: number) =>
    Math.min(...under.map((u) => contrast(mix(u, c, o), mix(u, c, 0))));
  let [c, o] = [colour, opacity];
  while (o < 1 && seen(c, o) < least) o = Math.min(1, o + 0.05);
  const towards =
    under.reduce((sum, u) => sum + luminance(u), 0) / under.length > 0.18 ? "#000000" : "#ffffff";
  for (let t = 0.05; t <= 1 && seen(c, o) < least; t += 0.05) c = mix(colour, towards, t);
  return { colour: c, opacity: Math.round(o * 100) / 100, moved: c !== colour || o !== opacity };
}
