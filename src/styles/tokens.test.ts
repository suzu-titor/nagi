import { describe, expect, it } from "vitest";
import { colour, readingProblems } from "./readable-pairs";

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

describe.each(Object.entries(themes))("%s colours", (_name, tokens) => {
  const token = (name: string) => {
    // A token may name another, as the dialog's fields do.
    const named = (key: string): string | undefined => {
      const other = tokens[key]?.match(/^var\(--([\w-]+)\)$/)?.[1];
      return other ? named(other) : tokens[key];
    };
    const value = name === "white" ? "#ffffff" : named(name);
    // Without this, a colour that is gone counts as black, which is easy to read on white.
    if (!value || !/^(#[0-9a-f]{6}$|rgba?\()/i.test(value)) throw new Error(`No colour --${name}`);
    return value;
  };

  it("keeps words, focus and control edges readable", () => {
    expect(readingProblems(token)).toEqual([]);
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
