/**
 * What has to stay readable, whichever theme is on: text at 4.5:1, focus and control
 * edges at 3:1. Used by the tests of tokens.css and of every theme.
 */
type Colour = [number, number, number, number];

export function colour(value: string): Colour {
  if (value.startsWith("#")) {
    const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16));
    return [r, g, b, 1];
  }
  const [r = 0, g = 0, b = 0, a = 1] = (value.match(/[\d.]+/g) ?? []).map(Number);
  return [r, g, b, a];
}

const over = ([r, g, b, a]: Colour, under: Colour): Colour => [
  r * a + under[0] * (1 - a),
  g * a + under[1] * (1 - a),
  b * a + under[2] * (1 - a),
  1,
];

function luminance(c: Colour): number {
  const [r = 0, g = 0, b = 0] = c
    .slice(0, 3)
    .map((v) => v / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Colour, b: Colour): number {
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

/** Ink, the surfaces under it from the back to the front, and the least it may be. */
type Pair = [string, string[], number];
const surfaces = ["chrome", "sidebar", "surface", "field", "raised", "said", "current", "sheet"];
const pairs: Pair[] = [
  ...surfaces.flatMap((s): Pair[] => [
    ["ink", [s], 4.5],
    ["ink-2", [s], 4.5],
    ["ink-3", [s], 4.5],
    ["focus", [s], 3],
  ]),
  ["ink-3", ["surface", "hover"], 4.5],
  ["ink-3", ["chrome", "hover"], 4.5],
  ["ink", ["chrome", "press"], 4.5],
  ["ink-2", ["chrome", "press"], 4.5],
  ["ink", ["surface", "selection"], 4.5],
  ["ink", ["surface", "selected"], 4.5],
  ...["chrome", "surface", "raised", "sheet"].map((s): Pair => ["control-line", [s], 3]),
  ["on-accent", ["accent"], 4.5],
  ["on-accent", ["accent-hover"], 4.5],
  ["on-accent", ["accent-press"], 4.5],
  ["danger", ["surface"], 4.5],
  ["danger", ["sheet"], 4.5],
  ["danger", ["chrome"], 4.5],
  ["added", ["surface"], 4.5],
  ["removed", ["surface"], 4.5],
  ["marked-ink", ["marked"], 4.5],
  // Graphite is see-through, so it is measured over a white page.
  ...["float-top", "float-bottom"].flatMap((g): Pair[] => [
    ["float-ink", ["white", g], 4.5],
    ["float-ink-2", ["white", g], 4.5],
    ["float-ink", ["white", g, "float-hover"], 4.5],
    ["float-focus", ["white", g], 3],
  ]),
];

/** Each pair that falls short, in words. `token` gives the value of a name. */
export function readingProblems(token: (name: string) => string): string[] {
  const value = (name: string) => colour(name === "white" ? "#ffffff" : token(name));
  return pairs.flatMap(([ink, back, least]) => {
    const under = back.map(value).reduce((base, c) => over(c, base));
    const found = contrast(over(value(ink), under), under);
    return found < least ? [`${ink} on ${back.join(" + ")}: ${found.toFixed(2)}`] : [];
  });
}
