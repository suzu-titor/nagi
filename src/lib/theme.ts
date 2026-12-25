/**
 * A theme is data: named colours and a few words, never styles or scripts. A shared
 * theme file is checked by `parseTheme` and can only ever set what is listed here.
 */
import { contrast, isHex, isLight, mix, on, readable, shift, worst } from "./colour";

export interface ThemeColors {
  /** The window around the pages: toolbar, sidebar and title bar. */
  chrome: string;
  sidebar: string;
  /** Panels, conversations and notes. */
  surface: string;
  /** Fields and code lying on a surface. */
  field: string;
  raised: string;
  ink: string;
  accent: string;
  /** Text on the accent. */
  onAccent: string;
  /** Menus and other parts that come and go. */
  float: string;
  floatInk: string;
  /** Behind the new tab page and the greeting. */
  page: string;
}

export interface Theme {
  /** Lowercase letters, digits and dashes. Built-in ones cannot be replaced. */
  id: string;
  name: string;
  author: string;
  base: "light" | "dark";
  colors: ThemeColors;
  /** Two or three colours for the new tab page, top to bottom, or none. */
  backdrop: string[];
}

/** The outside of a theme file. */
export interface ThemeFile {
  nagiTheme: 1;
  theme: Theme;
}

export const COLOUR_NAMES = [
  "chrome",
  "sidebar",
  "surface",
  "field",
  "raised",
  "ink",
  "accent",
  "onAccent",
  "float",
  "floatInk",
  "page",
] as const satisfies readonly (keyof ThemeColors)[];

export const MAX_THEME_BYTES = 64 * 1024;
export const MAX_NAME = 40;
export const MAX_AUTHOR = 60;
export const MAX_THEMES = 100;

/** The two inks Nagi writes with on a page's own colours. */
export const PAGE_INKS = { dark: "#141413", light: "#f0efeb" } as const;

export class ThemeError extends Error {}

const refuse = (why: string): never => {
  throw new ThemeError(why);
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Refuses anything that is not on the list, whatever it is called. */
function only(value: unknown, allowed: readonly string[], what: string): Record<string, unknown> {
  if (!isObject(value)) return refuse(`${what} is missing or is not a list of named values.`);
  const extra = Object.keys(value).find((key) => !allowed.includes(key));
  if (extra !== undefined) {
    return refuse(`${what} has something Nagi does not know: "${extra.slice(0, 40)}".`);
  }
  return value;
}

/** Plain words on one line. No control characters or marks that reverse reading order. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

function words(value: unknown, what: string, most: number, least: number): string {
  if (typeof value !== "string") return refuse(`${what} must be text.`);
  const text = value.trim();
  if (text.length < least) return refuse(`${what} is empty.`);
  if (text.length > most) return refuse(`${what} is longer than ${most} characters.`);
  if (UNPRINTABLE.test(text)) return refuse(`${what} has characters that cannot be shown.`);
  return text;
}

const colour = (value: unknown, what: string): string =>
  isHex(value)
    ? value.toLowerCase()
    : refuse(`${what} must be a colour written like #a1b2c3, with nothing else.`);

export const isThemeId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z\d-]{1,48}$/.test(value);

/** Checks the shape only. Contrast is `repairTheme`'s job. */
function readTheme(value: unknown): Theme {
  const theme = only(value, ["id", "name", "author", "base", "colors", "backdrop"], "The theme");
  const colours = only(theme.colors, COLOUR_NAMES, "The list of colours");
  const base = theme.base;
  if (base !== "light" && base !== "dark") return refuse('The base must be "light" or "dark".');
  const backdrop = theme.backdrop ?? [];
  if (!Array.isArray(backdrop) || backdrop.length === 1 || backdrop.length > 3) {
    return refuse("The backdrop must be two or three colours, or none.");
  }
  if (theme.id !== undefined && !isThemeId(theme.id)) {
    return refuse("The id may only have lowercase letters, digits and dashes.");
  }
  return {
    id: (theme.id as string | undefined) ?? "",
    name: words(theme.name, "The name", MAX_NAME, 1),
    author: words(theme.author ?? "", "The author", MAX_AUTHOR, 0),
    base,
    colors: Object.fromEntries(
      COLOUR_NAMES.map((name) => [name, colour(colours[name], `The colour "${name}"`)]),
    ) as unknown as ThemeColors,
    backdrop: backdrop.map((stop, i) => colour(stop, `Backdrop colour ${i + 1}`)),
  };
}

export interface Repaired {
  theme: Theme;
  /** What was changed, in words for the person. Empty when nothing was. */
  notices: string[];
}

/** A page's own colours must take one of Nagi's two inks everywhere. */
export function pageInk(colours: string[]): string | null {
  const reads = (ink: string) => worst(ink, colours) >= 4.5;
  if (reads(PAGE_INKS.dark) && !reads(PAGE_INKS.light)) return PAGE_INKS.dark;
  if (reads(PAGE_INKS.light) && !reads(PAGE_INKS.dark)) return PAGE_INKS.light;
  if (!reads(PAGE_INKS.dark)) return null;
  return worst(PAGE_INKS.dark, colours) > worst(PAGE_INKS.light, colours)
    ? PAGE_INKS.dark
    : PAGE_INKS.light;
}

/**
 * Makes a theme readable: text at least 4.5:1 and controls 3:1. Only what fails is
 * changed, and only as far as needed.
 */
export function repairTheme(input: Theme): Repaired {
  const notices: string[] = [];
  const colors = { ...input.colors };
  let backdrop = [...input.backdrop];

  const base: Theme["base"] = isLight(colors.surface) ? "light" : "dark";
  if (base !== input.base) {
    notices.push(
      `It calls itself ${input.base}, but its pages are ${base}, so Nagi treats it as ${base}.`,
    );
  }
  const far = base === "light" ? "#000000" : "#ffffff";
  const near = base === "light" ? "#ffffff" : "#000000";

  // Every surface must leave room for text in several strengths.
  const surfaces = ["chrome", "sidebar", "surface", "field", "raised"] as const;
  let moved = false;
  for (const name of surfaces) {
    let step = 0;
    while (contrast(far, colors[name]) < 9 && step < 40) {
      colors[name] = mix(colors[name], near, 0.08);
      step += 1;
      moved = true;
    }
  }
  if (moved) {
    notices.push(`Made some backgrounds ${base === "light" ? "lighter" : "darker"}.`);
  }
  const under = surfaces.map((name) => colors[name]);

  // A little over 4.5, which leaves room for the hovered and chosen tints over it.
  if (worst(colors.ink, under) < 5) {
    colors.ink = readable(colors.ink, under, 7);
    notices.push("Changed the text colour so it can be read.");
  }
  if (worst(colors.accent, [colors.surface, colors.chrome, colors.raised]) < 3) {
    colors.accent = readable(colors.accent, [colors.surface, colors.chrome, colors.raised], 3);
    notices.push("Changed the accent so buttons and switches stand out.");
  }
  if (contrast(colors.onAccent, colors.accent) < 4.5) {
    colors.onAccent = readable(colors.onAccent, [colors.accent], 4.5);
    notices.push("Changed the text on buttons so it can be read.");
  }

  // Menus are see-through, so they are measured over a white page, at their thinnest
  // and along both ends of their gradient.
  const glass = () =>
    [shift(colors.float, 6), shift(colors.float, -7)].map((end) => on(end, 0.88, "#ffffff"));
  if (worst(colors.floatInk, glass()) < 5) {
    colors.floatInk = isLight(colors.floatInk) ? "#ffffff" : "#000000";
    let step = 0;
    while (worst(colors.floatInk, glass()) < 6 && step < 40) {
      colors.float = mix(colors.float, isLight(colors.floatInk) ? "#000000" : "#ffffff", 0.1);
      step += 1;
    }
    notices.push("Changed the menu colours so their words can be read.");
  }

  const sky = () => [colors.page, ...backdrop];
  if (!pageInk(sky())) {
    const ink = base === "light" ? PAGE_INKS.dark : PAGE_INKS.light;
    colors.page = readable(colors.page, [ink], 4.6);
    backdrop = backdrop.map((stop) => readable(stop, [ink], 4.6));
    notices.push("Evened out the new tab background so words can be read on it.");
  }
  return { theme: { ...input, base, colors, backdrop }, notices };
}

/** Reads a `.nagitheme` file. Throws `ThemeError` with a reason a person can act on. */
export function parseTheme(text: string): Repaired {
  if (new TextEncoder().encode(text).length > MAX_THEME_BYTES) {
    return refuse("The file is larger than 64 KB, so it is not a theme.");
  }
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return refuse("The file is not a theme file. It could not be read as JSON.");
  }
  const file = only(data, ["nagiTheme", "theme"], "The file");
  if (file.nagiTheme !== 1) {
    return refuse("The file is not a Nagi theme, or is from a newer version of Nagi.");
  }
  return repairTheme(readTheme(file.theme));
}

export function writeTheme(theme: Theme): string {
  const file: ThemeFile = { nagiTheme: 1, theme };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** Saved themes that no longer make sense are dropped, not guessed at. */
export function normalizeThemes(saved: unknown): Theme[] {
  if (!Array.isArray(saved)) return [];
  const seen = new Set<string>();
  return saved.slice(0, MAX_THEMES).flatMap((value) => {
    try {
      const { theme } = repairTheme(readTheme(value));
      if (!theme.id || seen.has(theme.id)) return [];
      seen.add(theme.id);
      return [theme];
    } catch {
      return [];
    }
  });
}
