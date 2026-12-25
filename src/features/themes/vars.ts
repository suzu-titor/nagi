/**
 * Every token a theme or a look changes, from the theme's few colours. The rules are
 * written so that Nagi Light and Nagi Dark come out exactly as tokens.css draws them.
 */
import { chroma, contrast, isLight, mix, on, readable, shift, veil, worst } from "../../lib/colour";
import type { FontId, Look } from "../../lib/prefs/look";
import { PAGE_INKS, pageInk, type Theme, type ThemeColors } from "../../lib/theme";
import { NAGI_DARK, NAGI_LIGHT } from "./presets";

export const FONT_STACKS: Record<FontId, string> = {
  inter: '"Inter Variable", "Segoe UI Variable Text", "Segoe UI", sans-serif',
  segoe: '"Segoe UI Variable Text", "Segoe UI", sans-serif',
  newsreader: '"Newsreader Variable", Georgia, "Yu Mincho", serif',
  georgia: 'Georgia, "Yu Mincho", serif',
  mono: '"JetBrains Mono Variable", "Cascadia Code", Consolas, monospace',
};

export const FONT_NAMES: Record<FontId, string> = {
  inter: "Inter",
  segoe: "Segoe UI",
  newsreader: "Newsreader",
  georgia: "Georgia",
  mono: "JetBrains Mono",
};

export const RADII = {
  "radius-s": 9,
  "radius-m": 12,
  "radius-l": 18,
  "radius-field": 18,
  "radius-menu": 18,
  "radius-sheet": 20,
  "radius-panel": 22,
  "radius-dialog": 26,
} as const;

const DENSITY = {
  compact: { step: -4, control: 28, space: 3 },
  regular: { step: 0, control: 30, space: 4 },
  roomy: { step: 4, control: 34, space: 5 },
} as const;

/** The same as the reduced values in motion.css, which a test compares. */
export const LESS_MOTION: Record<string, string> = {
  "t-press": "0ms",
  "t-hover": "80ms",
  "t-focus": "80ms",
  "t-pop": "100ms",
  "t-pop-out": "80ms",
  "t-tab": "0ms",
  "t-side": "0ms",
  "t-side-out": "0ms",
  "t-space": "0ms",
  "t-book": "0ms",
  rise: "0px",
  "grow-from": "1",
  "press-scale": "1",
};

/** And the full ones, for someone who wants movement although Windows says less. */
export const FULL_MOTION: Record<string, string> = {
  "t-press": "120ms",
  "t-hover": "120ms",
  "t-focus": "120ms",
  "t-pop": "200ms",
  "t-pop-out": "120ms",
  "t-tab": "200ms",
  "t-side": "280ms",
  "t-side-out": "200ms",
  "t-space": "280ms",
  "t-book": "280ms",
  rise: "6px",
  "grow-from": "0.96",
  "press-scale": "0.97",
};

const px = (value: number) => `${Math.round(value * 100) / 100}px`;

/** The colour that white or ink marks are drawn with, over this surface. */
const INK_ON_LIGHT = "#181818";

/** The accent as it can be used: the person's choice, moved until it can be seen. */
export function usableAccent(theme: Theme, chosen: string | null): string {
  const c = theme.colors;
  return chosen ? readable(chosen, [c.surface, c.chrome, c.raised], 3) : c.accent;
}

/** A see-through mark of `colour`, made more solid until it can be seen on every surface. */
function ring(colour: string, alpha: number, under: string[], least: number): string {
  const seen = (a: number) => Math.min(...under.map((u) => contrast(on(colour, a, u), u)));
  let a = alpha;
  while (seen(a) < least && a < 1) a = Math.min(1, Math.round((a + 0.025) * 1000) / 1000);
  return seen(a) >= least ? veil(colour, a) : readable(colour, under, least);
}

/** A tint, thinned until `ink` still reads on it wherever it lies. */
function tinted(shade: string, alpha: number, under: string[], ink: string): string {
  let a = alpha;
  while (a > 0.02 && under.some((u) => contrast(ink, on(shade, a, u)) < 4.55)) {
    a = Math.round((a - 0.01) * 1000) / 1000;
  }
  return veil(shade, a);
}

/** `from` moved towards `to`, but only as far as `ink` still reads on it. */
function raise(from: string, to: string, by: number, ink: string): string {
  let t = by;
  while (t > 0 && contrast(ink, mix(from, to, t)) < 4.55) t -= 0.005;
  return mix(from, to, Math.max(0, t));
}

/**
 * A wanted colour, moved only if it falls short. Nagi's own values pass as they are;
 * a rule's result gets a little to spare, for rounding.
 */
function settle(wanted: string, under: string[], least: number): string {
  return readable(wanted, under, least) === wanted ? wanted : readable(wanted, under, least + 0.05);
}

export function themeVars(theme: Theme, look: Look, solidly = false): Record<string, string> {
  const c = theme.colors;
  const dark = theme.base === "dark";
  const ref = dark ? NAGI_DARK.colors : NAGI_LIGHT.colors;
  /** Nagi's own value while the colours it comes from are Nagi's, else the rule's. */
  const own = (from: (keyof ThemeColors)[], nagi: string, rule: () => string) =>
    from.every((name) => c[name] === ref[name]) ? nagi : rule();
  /** Shades of the surface, so lines and hovers keep the theme's temperature. */
  const shade = dark ? "#ffffff" : c.ink;

  const sidebar = c.sidebar;
  const current = dark ? raise(c.chrome, "#ffffff", 0.09, c.ink) : mix(c.surface, "#ffffff", 0.2);
  const said = dark
    ? raise(c.chrome, "#ffffff", 0.045, c.ink)
    : raise(c.field, c.ink, 0.009, c.ink);
  const sheet = dark ? mix(c.raised, c.chrome, 0.125) : mix(c.surface, "#ffffff", 0.4);
  /** A dialog in the dark lifts its fields a little off the sheet. */
  const dialogField = raise(c.field, "#ffffff", 0.055, c.ink);
  const dialogRaised = raise(c.raised, "#ffffff", 0.05, c.ink);
  const surfaces = [c.chrome, sidebar, c.surface, c.field, c.raised, current, said, sheet];
  if (dark) surfaces.push(dialogField, dialogRaised);

  const tint = (alpha: number) => tinted(shade, alpha, surfaces, c.ink);
  const line = veil(shade, 0.08);
  const hoverAlpha = dark ? 0.055 : 0.05;
  const pressAlpha = dark ? 0.1 : 0.09;
  const hovered = on(shade, hoverAlpha, c.surface);
  const pressed = on(shade, pressAlpha, c.chrome);
  const hoveredRow = on(shade, hoverAlpha, c.chrome);
  const ink2 = settle(
    own(["ink", "surface", "chrome", "field"], dark ? "#c6c6c5" : "#444443", () =>
      mix(c.ink, c.surface, 0.2),
    ),
    [...surfaces, pressed],
    4.5,
  );
  const ink3 = settle(
    own(["ink", "surface", "chrome", "field"], dark ? "#a0a0a0" : "#636362", () =>
      mix(c.ink, c.surface, 0.37),
    ),
    [...surfaces, hovered, hoveredRow],
    4.5,
  );

  const accent = usableAccent(theme, look.accent);
  const onAccent = look.accent
    ? worst(accent, ["#ffffff"]) >= worst(accent, [INK_ON_LIGHT])
      ? "#ffffff"
      : INK_ON_LIGHT
    : c.onAccent;
  const neutral = chroma(accent) < 12;
  /** The accent a step lighter or darker, without losing the words on it. */
  const step = (to: string, by: number) => {
    const moved = mix(accent, to, by);
    if (contrast(onAccent, moved) >= 4.5) return moved;
    return mix(accent, to === "#ffffff" ? "#000000" : "#ffffff", by);
  };
  const hover = neutral && dark ? mix(accent, "#ffffff", 1) : step("#ffffff", neutral ? 0.1 : 0.12);
  const press = step("#000000", neutral ? (dark ? 0.107 : 0.53) : 0.16);

  const mark = neutral ? (dark ? accent : c.ink) : accent;
  const typingUnder = [c.field, current, c.raised, c.surface];
  const focus = neutral ? ring(mark, 0.55, surfaces, 3) : readable(mark, surfaces, 3);
  const typing = neutral
    ? ring(mark, dark ? 0.42 : 0.475, typingUnder, 3)
    : readable(mark, typingUnder, 3);
  const control = settle(
    own(["ink", "surface", "chrome", "raised"], dark ? "#7d7d7a" : "#80807d", () =>
      mix(c.chrome, c.ink, 0.45),
    ),
    [c.chrome, c.surface, c.raised, sheet, ...(dark ? [dialogRaised] : [])],
    3,
  );
  const state = (light: string, night: string, under: string[]) =>
    settle(dark ? night : light, under, 4.5);

  const vars: Record<string, string> = {
    ink: c.ink,
    "ink-2": ink2,
    "ink-3": ink3,
    ground: c.chrome,
    chrome: c.chrome,
    sidebar,
    surface: c.surface,
    field: c.field,
    raised: c.raised,
    current,
    said,
    sheet,
    line,
    "control-line": control,
    hover: tint(hoverAlpha),
    press: tint(pressAlpha),
    track: tint(dark ? 0.08 : 0.07),
    thumb: dark ? mix(c.chrome, "#ffffff", 0.185) : "#ffffff",
    accent,
    "accent-hover": hover,
    "accent-press": press,
    "on-accent": onAccent,
    selected: tint(dark ? 0.1 : 0.08),
    selection: tint(dark ? 0.22 : 0.16),
    focus,
    typing,
    halo: `0 0 0 4px ${veil(mark, dark ? 0.1 : 0.08)}`,
    danger: state("#a3231b", "#ff9a90", [c.surface, c.chrome, sheet]),
    // A dialog's surface is the sheet.
    added: state("#1d6b3a", "#7fd09b", [c.surface, sheet]),
    removed: state("#a12c23", "#ff9a90", [c.surface, sheet]),
  };

  if (dark) {
    vars["dialog-field"] = dialogField;
    vars["dialog-raised"] = dialogRaised;
  } else {
    vars["lift-small"] = `0 0 0 0.5px ${veil(c.ink, 0.06)}, 0 1px 2px ${veil(c.ink, 0.07)}`;
    vars.lift = `0 0 0 1px ${veil(c.ink, 0.07)}, 0 1px 2px ${veil(c.ink, 0.05)}, 0 6px 20px ${veil(c.ink, 0.05)}`;
    vars["sheet-edge"] = `0 0 0 1px ${veil(c.ink, 0.06)}`;
    vars.scrim = veil(c.ink, 0.16);
  }

  Object.assign(vars, floating(c, look, solidly));
  Object.assign(vars, backdrops(theme, solidly));

  vars["font-ui"] = FONT_STACKS[look.uiFont];
  vars["font-read"] = FONT_STACKS[look.readFont];
  vars["text-scale"] = String(look.textSize);
  vars["text-s"] = px(12 * look.textSize);
  vars["text-m"] = px(13 * look.textSize);
  vars["text-l"] = px(15 * look.textSize);
  vars["serif-s"] = px(15 * look.textSize);
  vars["serif-m"] = px(18 * look.textSize);
  vars["serif-l"] = px(22 * look.textSize);
  vars["serif-xl"] = px(34 * look.textSize);
  vars.read = `var(--read-weight) ${px(15 * look.textSize)} / 1.65 var(--font-read)`;

  const density = DENSITY[look.density];
  vars["row-step"] = px(density.step);
  vars.control = px(density.control);
  vars.space = px(density.space);

  vars["corner-scale"] = String(look.corners);
  for (const [name, size] of Object.entries(RADII)) vars[name] = px(size * look.corners);

  if (look.motion !== "system") {
    Object.assign(vars, look.motion === "less" ? LESS_MOTION : FULL_MOTION);
  }
  return vars;
}

/** Menus and the other parts that come and go. `glass` says how much shows through. */
function floating(c: ThemeColors, look: Look, solidly: boolean): Record<string, string> {
  const glass = solidly ? 0 : look.glass;
  const [top, bottom] = [shift(c.float, 6), shift(c.float, -7)];
  // 0.92 at the usual setting. Never so thin that quiet words fade into a white page.
  const alpha = glass <= 0.4 ? 1 - 0.2 * glass : 0.92 - ((glass - 0.4) / 0.6) * 0.04;
  const paint = (colour: string) =>
    glass === 0 ? colour : veil(colour, Math.round(alpha * 1000) / 1000);
  const lightWords = isLight(c.floatInk);
  const film = (a: number) => veil(lightWords ? "#ffffff" : "#000000", a);
  const under = [on(top, alpha, "#ffffff"), on(bottom, alpha, "#ffffff")];
  const hovered = under.map((u) => on(lightWords ? "#ffffff" : "#000000", 0.1, u));
  const ink = settle(c.floatInk, [...under, ...hovered], 4.5);
  const vars: Record<string, string> = {
    "float-top": paint(top),
    "float-bottom": paint(bottom),
    "float-ink": ink,
    "float-ink-2": readable(mix(ink, c.float, 0.25), under, 4.55),
    "float-hover": film(0.1),
    "float-raised": film(0.16),
    "float-line": film(0.09),
    "float-focus": lightWords ? ring("#ffffff", 0.62, under, 3) : readable(ink, under, 3),
    "float-danger": settle(lightWords ? "#ff9d93" : "#a3231b", under, 4.5),
    "float-blur": glass === 0 ? "none" : `blur(${px(10 + 25 * glass)})`,
  };
  if (!lightWords) {
    vars["float-edge"] = "inset 0 1px 0 rgb(255 255 255 / 0.6), inset 0 0 0 1px rgb(0 0 0 / 0.08)";
  }
  return vars;
}

/** What is behind the new tab page and the greeting. */
function backdrops(theme: Theme, solidly: boolean): Record<string, string> {
  const c = theme.colors;
  const ref = theme.base === "dark" ? NAGI_DARK.colors : NAGI_LIGHT.colors;
  const stops = theme.backdrop;
  const nagi = !stops.length && c.page === ref.page;
  const ink = nagi
    ? theme.base === "dark"
      ? PAGE_INKS.light
      : PAGE_INKS.dark
    : (pageInk([c.page, ...stops]) ?? (theme.base === "dark" ? PAGE_INKS.light : PAGE_INKS.dark));
  const lightInk = isLight(ink);
  const vars: Record<string, string> = {
    page: c.page,
    "page-ink": ink,
    "page-field": solidly
      ? nagi
        ? "light-dark(#ffffff, #636278)"
        : mix(c.page, "#ffffff", lightInk ? 0.2 : 1)
      : `rgb(255 255 255 / ${lightInk ? 0.2 : 0.66})`,
  };
  // Nagi's own two keep the greeting's sky that tokens.css draws.
  if (nagi) return vars;
  const top = stops[0] ?? c.page;
  const middle = stops
    .slice(1)
    .map((stop, i) => `${stop} ${Math.round(((i + 1) * 80) / stops.length)}%`);
  vars["sky-top"] = top;
  vars.sky = `linear-gradient(${["var(--sky-top)", ...middle, "var(--page)"].join(", ")})`;
  if (stops.length) {
    vars.backdrop = `linear-gradient(${stops.join(", ")})`;
    vars["backdrop-ink"] = ink;
    vars["backdrop-quiet"] = readable(mix(ink, stops.at(-1) ?? c.page, 0.3), stops, 4.55);
  }
  return vars;
}
