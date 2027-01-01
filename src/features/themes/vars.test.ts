import { describe, expect, it } from "vitest";
import { LOOK, type Look } from "../../lib/prefs/look";
import { COLOUR_NAMES, repairTheme, type Theme } from "../../lib/theme";
import { colour, readingProblems } from "../../styles/readable-pairs";
import { HOLIDAY, NAGI_DARK, NAGI_LIGHT, PRESETS, themeFor } from "./presets";
import { FULL_MOTION, LESS_MOTION, themeVars, usableAccent } from "./vars";

// @ts-expect-error: the app has no Node types, and only this test reads files.
const { readFileSync } = await import("node:fs");
const read = (path: string): string => readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const tokensCss = read("src/styles/tokens.css");

function block(css: string, selector: string): Record<string, string> {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`No ${selector}`);
  const body = css.slice(at, css.indexOf("\n}", at));
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]?.trim()]),
  );
}
const light = block(tokensCss, ":root");
const dark = { ...light, ...block(tokensCss, ':root[data-theme="dark"]') };
const tidy = (value: string) => value.replace(/\s+/g, " ").replace(/\( /g, "(").trim();

/** What the window has when a theme is on: the file, then the theme over it. */
function tokens(theme: Theme, look: Look = LOOK, solid = false): Record<string, string> {
  const base = theme.base === "dark" ? dark : light;
  return {
    ...base,
    ...(solid ? block(tokensCss, ":root[data-solid]") : {}),
    ...themeVars(theme, look, solid),
  };
}

function problems(theme: Theme, look: Look = LOOK, solid = false): string[] {
  const all = tokens(theme, look, solid);
  const named = (key: string): string => {
    const value = all[key] ?? "";
    const other = value.match(/^var\(--([\w-]+)\)$/)?.[1];
    return other ? named(other) : value;
  };
  const found = readingProblems(named);
  if (theme.base === "dark") {
    const dialog = { field: all["dialog-field"], raised: all["dialog-raised"], surface: all.sheet };
    found.push(
      ...readingProblems(
        (name) => (dialog as Record<string, string | undefined>)[name] ?? named(name),
      ).map((p) => `in a dialog, ${p}`),
    );
  }
  return found;
}

describe("Nagi's own two themes", () => {
  it.each([
    ["light", NAGI_LIGHT, light],
    ["dark", NAGI_DARK, dark],
  ])("come out of the rules exactly as tokens.css draws Nagi %s", (_name, theme, file) => {
    const differ = Object.entries(themeVars(theme, LOOK)).flatMap(([name, value]) => {
      const written = file[name];
      if (written === undefined) return [`${name} is not in tokens.css`];
      return tidy(written) === tidy(value) ? [] : [`${name}: ${written} became ${value}`];
    });
    expect(differ).toEqual([]);
  });

  it("stay exact when solid", () => {
    const solid = block(tokensCss, ":root[data-solid]");
    for (const theme of [NAGI_LIGHT, NAGI_DARK]) {
      const vars = themeVars(theme, LOOK, true);
      for (const [name, value] of Object.entries(solid)) expect(vars[name], name).toBe(value);
    }
  });

  it("give the same colours to a copy of them", () => {
    const copy = { ...NAGI_LIGHT, id: "mine", name: "Mine" };
    expect(themeVars(copy, LOOK)).toEqual(themeVars(NAGI_LIGHT, LOOK));
  });
});

describe("presets", () => {
  it("are the eleven, five light and six dark, with their own ids and names", () => {
    expect(PRESETS.map((t) => t.name)).toEqual([
      "Nagi Light",
      "Nagi Dark",
      "Jet",
      "Graphite",
      "Midnight",
      "Sakura",
      "Matcha",
      "Lavender",
      "Ocean",
      "Espresso",
      "Paper",
    ]);
    expect(PRESETS.filter((t) => t.base === "dark")).toHaveLength(6);
    expect(new Set(PRESETS.map((t) => t.id)).size).toBe(11);
  });

  it.each([...PRESETS, ...HOLIDAY].map((t) => [t.name, t] as const))(
    "%s keeps words, focus and control edges readable",
    (_name, theme) => {
      expect(repairTheme(theme).notices).toEqual([]);
      expect(problems(theme)).toEqual([]);
      expect(problems(theme, LOOK, true)).toEqual([]);
      expect(problems(theme, { ...LOOK, glass: 1 })).toEqual([]);
      expect(problems(theme, { ...LOOK, glass: 0 })).toEqual([]);
    },
  );

  it.each([...PRESETS, ...HOLIDAY].map((t) => [t.name, t] as const))(
    "%s keeps code readable on fields and pages",
    (_name, theme) => {
      const css = read("src/features/build/build.css");
      const code = block(css, theme.base === "dark" ? ':root[data-theme="dark"]' : ":root");
      const all = tokens(theme);
      for (const [name, value] of Object.entries(code)) {
        for (const under of ["surface", "field"]) {
          expect(ratio(value, all[under] as string), `${name} on ${under}`).toBeGreaterThanOrEqual(
            4.5,
          );
        }
      }
    },
  );

  it.each([...PRESETS, ...HOLIDAY].map((t) => [t.name, t] as const))(
    "%s keeps its greeting and new tab words readable",
    (_name, theme) => {
      const all = tokens(theme);
      const ink = all["page-ink"] as string;
      for (const stop of [theme.colors.page, ...theme.backdrop]) {
        expect(ratio(ink, stop), stop).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});

function ratio(a: string, b: string): number {
  const lum = (value: string) => {
    const [r = 0, g = 0, b2 = 0] = colour(value)
      .slice(0, 3)
      .map((v) => v / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b2;
  };
  const [low = 0, high = 0] = [lum(a), lum(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

describe("any theme a person could make", () => {
  it("is readable after repair, whatever the colours, with any accent", () => {
    let seed = 11;
    const random = () => {
      seed = (seed * 48271) % 2147483647;
      return `#${(seed % 0x1000000).toString(16).padStart(6, "0")}`;
    };
    const bad: string[] = [];
    for (let i = 0; i < 150; i += 1) {
      const wild: Theme = {
        ...NAGI_LIGHT,
        id: "wild",
        colors: Object.fromEntries(
          COLOUR_NAMES.map((n) => [n, random()]),
        ) as unknown as Theme["colors"],
        backdrop: [random(), random()],
      };
      const { theme } = repairTheme(wild);
      const found = problems(theme, { ...LOOK, accent: i % 2 ? random() : null });
      if (found.length) bad.push(`${JSON.stringify(theme.colors)} ${found.join(", ")}`);
    }
    expect(bad).toEqual([]);
  });
});

describe("the look", () => {
  it("changes corners and text size", () => {
    const square = themeVars(NAGI_LIGHT, { ...LOOK, corners: 0, textSize: 1.25 });
    expect(square["radius-dialog"]).toBe("0px");
    expect(square["corner-scale"]).toBe("0");
    expect(square["text-m"]).toBe("16.25px");
    const round = themeVars(NAGI_LIGHT, { ...LOOK, corners: 1.4 });
    expect(round["radius-sheet"]).toBe("28px");
  });

  it("changes density, fonts and glass", () => {
    const vars = themeVars(NAGI_LIGHT, {
      ...LOOK,
      density: "compact",
      uiFont: "segoe",
      readFont: "georgia",
      glass: 0,
    });
    expect(vars["row-step"]).toBe("-4px");
    expect(vars.control).toBe("28px");
    expect(vars["font-ui"]).not.toContain("Inter");
    expect(vars["font-read"]).toContain("Georgia");
    expect(vars["float-blur"]).toBe("none");
    expect(vars["float-top"]).toBe("#383839");
  });

  it("uses the same durations as motion.css for less and for full movement", () => {
    const motion = read("src/styles/motion.css");
    const full = block(motion, ":root");
    const reduced = block(
      motion.slice(motion.indexOf("@media (prefers-reduced-motion")),
      "  :root",
    );
    for (const [name, value] of Object.entries(FULL_MOTION)) expect(full[name], name).toBe(value);
    for (const [name, value] of Object.entries(LESS_MOTION))
      expect(reduced[name], name).toBe(value);
    expect(themeVars(NAGI_LIGHT, LOOK)["t-tab"]).toBeUndefined();
    expect(themeVars(NAGI_LIGHT, { ...LOOK, motion: "less" })["t-tab"]).toBe("0ms");
    expect(themeVars(NAGI_LIGHT, { ...LOOK, motion: "full" })["t-tab"]).toBe("200ms");
  });

  it("moves an accent only as far as it takes to see it", () => {
    expect(usableAccent(NAGI_LIGHT, "#7c3f76")).toBe("#7c3f76");
    const pale = usableAccent(NAGI_LIGHT, "#ffe27a");
    expect(pale).not.toBe("#ffe27a");
    expect(ratio(pale, NAGI_LIGHT.colors.chrome)).toBeGreaterThanOrEqual(3);
    expect(usableAccent(NAGI_LIGHT, null)).toBe(NAGI_LIGHT.colors.accent);
  });

  it("keeps a holiday theme for whoever wears it", () => {
    for (const theme of HOLIDAY) expect(themeFor(theme.base, theme.id, [])).toBe(theme);
  });

  it("falls back to Nagi's theme when the chosen one is gone", () => {
    expect(themeFor("light", "gone", [])).toBe(NAGI_LIGHT);
    expect(themeFor("dark", "sakura", [])).toBe(NAGI_DARK);
  });
});
