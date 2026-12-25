import { field, fill, oneOf, textOrNull, within } from "./fill";

/** Fonts that ship with Nagi or with Windows. Nothing is downloaded. */
export const FONTS = ["inter", "segoe", "newsreader", "georgia", "mono"] as const;
export type FontId = (typeof FONTS)[number];
export const DENSITIES = ["compact", "regular", "roomy"] as const;
export const MOTIONS = ["system", "full", "less"] as const;

/** How Nagi looks on top of the chosen theme. */
export interface Look {
  /** Ids of themes, for light and for dark. `theme` in Settings says which one is on. */
  lightTheme: string;
  darkTheme: string;
  /** "#rrggbb", or null for the theme's own. */
  accent: string | null;
  uiFont: FontId;
  readFont: FontId;
  /** 0.9 to 1.25 times the usual size. */
  textSize: number;
  density: (typeof DENSITIES)[number];
  /** How much shows through menus and other floating parts, 0 (solid) to 1. */
  glass: number;
  /** 0 (square) to 1.4 times the usual corners. */
  corners: number;
  motion: (typeof MOTIONS)[number];
}

export const LOOK: Look = {
  lightTheme: "nagi-light",
  darkTheme: "nagi-dark",
  accent: null,
  uiFont: "inter",
  readFont: "inter",
  textSize: 1,
  density: "regular",
  glass: 0.4,
  corners: 1,
  motion: "system",
};

export function normalizeLook(saved: unknown): Look {
  const look = fill(LOOK, saved);
  const accent = textOrNull(field(saved, "accent"));
  return {
    ...look,
    accent: accent && /^#[\da-f]{6}$/i.test(accent) ? accent : null,
    uiFont: oneOf(FONTS, look.uiFont, LOOK.uiFont),
    readFont: oneOf(FONTS, look.readFont, LOOK.readFont),
    textSize: within(0.9, 1.25, look.textSize),
    density: oneOf(DENSITIES, look.density, LOOK.density),
    glass: within(0, 1, look.glass),
    corners: within(0, 1.4, look.corners),
    motion: oneOf(MOTIONS, look.motion, LOOK.motion),
  };
}
