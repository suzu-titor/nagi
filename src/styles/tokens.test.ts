import { describe, expect, it } from "vitest";

// @ts-expect-error: the app has no Node types, and only this test reads a file.
const { readFileSync } = await import("node:fs");
const css = readFileSync("src/styles/tokens.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function block(selector: string): Record<string, string> {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`tokens.css has no ${selector}`);
  const body = css.slice(at, css.indexOf("\n}", at));
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]?.trim()]),
  );
}

const light = block(":root");
const dark = { ...light, ...block(':root[data-theme="dark"]') };
const themes = {
  light,
  dark,
  "dark dialog": { ...dark, ...block(':root[data-theme="dark"] .ui-dialog') },
};

type Colour = [number, number, number, number];

function colour(value: string): Colour {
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
const surfaces = ["chrome", "surface", "field", "raised", "said", "current", "sheet"];
const pairs: Pair[] = [
  ...surfaces.flatMap((s): Pair[] => [
    ["ink", [s], 4.5],
    ["ink-2", [s], 4.5],
    ["ink-3", [s], 4.5],
    ["focus", [s], 3],
  ]),
  ["ink-3", ["surface", "hover"], 4.5],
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

describe.each(Object.entries(themes))("%s colours", (_name, tokens) => {
  const token = (name: string) => {
    const value = name === "white" ? "#ffffff" : tokens[name];
    // Without this, a colour that is gone counts as black, which is easy to read on white.
    if (!value || !/^(#[0-9a-f]{6}$|rgba?\()/i.test(value)) throw new Error(`No colour --${name}`);
    return colour(value);
  };

  it("keeps words, focus and control edges readable", () => {
    const low = pairs.flatMap(([ink, back, least]) => {
      const under = back.map(token).reduce((base, c) => over(c, base));
      const found = contrast(over(token(ink), under), under);
      return found < least ? [`${ink} on ${back.join(" + ")}: ${found.toFixed(2)}`] : [];
    });
    expect(low).toEqual([]);
  });

  it("gives Nagi's own controls no blue", () => {
    // Covers, the greeting's sky and the pages are pictures, not controls.
    const blue = Object.entries(tokens).filter(([name, value]) => {
      if (/^(cover|sky|page)/.test(name) || !/^(#[0-9a-f]{6}|rgb\()/.test(value)) return false;
      const [r, g, b] = colour(value);
      const max = Math.max(r, g, b);
      const spread = max - Math.min(r, g, b);
      if (spread < 18 || spread / max <= 0.2) return false;
      const sector =
        max === r
          ? ((g - b) / spread) % 6
          : max === g
            ? (b - r) / spread + 2
            : (r - g) / spread + 4;
      const hue = (sector * 60 + 360) % 360;
      return hue >= 190 && hue <= 260;
    });
    expect(blue).toEqual([]);
  });
});
