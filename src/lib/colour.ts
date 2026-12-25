/** The colour arithmetic themes need. Colours are "#rrggbb" or channel triples. */
export type Rgb = [number, number, number];

export const isHex = (value: unknown): value is string =>
  typeof value === "string" && /^#[\da-f]{6}$/i.test(value);

export function rgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

const byte = (value: number) => Math.min(255, Math.max(0, Math.round(value)));

export const hex = ([r, g, b]: Rgb): string =>
  `#${[r, g, b].map((v) => byte(v).toString(16).padStart(2, "0")).join("")}`;

/** `from` moved `by` of the way towards `to`, 0 to 1. */
export function mix(from: string, to: string, by: number): string {
  const [a, b] = [rgb(from), rgb(to)];
  return hex([0, 1, 2].map((i) => (a[i] as number) * (1 - by) + (b[i] as number) * by) as Rgb);
}

/** Each channel moved by `by`, for the two ends of the graphite fill. */
export const shift = (colour: string, by: number): string =>
  hex(rgb(colour).map((v) => v + by) as Rgb);

/** `over` at `alpha` as seen on an opaque `under`. */
export const on = (over: string, alpha: number, under: string): string => mix(under, over, alpha);

export function luminance(colour: string): number {
  const [r, g, b] = rgb(colour).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

/** The least contrast against any of the backgrounds. */
export const worst = (colour: string, under: string[]): number =>
  Math.min(...under.map((u) => contrast(colour, u)));

export const isLight = (colour: string) => luminance(colour) > 0.18;

/** How far from grey, 0 to 255. */
export function chroma(colour: string): number {
  const channels = rgb(colour);
  return Math.max(...channels) - Math.min(...channels);
}

/**
 * The colour itself if it already reads on every background, otherwise moved
 * towards black or white only as far as it has to.
 */
export function readable(colour: string, under: string[], least: number): string {
  if (worst(colour, under) >= least) return colour;
  const end = worst("#000000", under) > worst("#ffffff", under) ? "#000000" : "#ffffff";
  let [low, high] = [0, 1];
  for (let i = 0; i < 12; i += 1) {
    const middle = (low + high) / 2;
    if (worst(mix(colour, end, middle), under) >= least) high = middle;
    else low = middle;
  }
  return mix(colour, end, high);
}

/** CSS for a colour that lets what is under it through. */
export const veil = (colour: string, alpha: number): string =>
  `rgb(${rgb(colour).join(" ")} / ${alpha})`;
