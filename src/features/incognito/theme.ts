/**
 * An incognito window has colours of its own, the same whatever the person chose for Nagi, so
 * that it can be told from the others at a glance. The rest of their look counts here too: the
 * size of the text, the font, the density, the corners and how much moves.
 */
import { createEffect } from "solid-js";
import { settings } from "../../lib/app-state";
import { LOOK } from "../../lib/prefs/look";
import type { Theme } from "../../lib/theme";
import { rule } from "../themes/appearance";
import { themeVars } from "../themes/vars";

/** A step below Nagi Dark, with no hue at all. */
export const INCOGNITO: Theme = {
  id: "incognito",
  name: "Incognito",
  author: "Nagi",
  base: "dark",
  colors: {
    chrome: "#0c0c0c",
    sidebar: "#0c0c0c",
    surface: "#191919",
    field: "#222222",
    raised: "#262626",
    ink: "#f2f2f2",
    accent: "#e8e8e8",
    onAccent: "#181818",
    float: "#303030",
    floatInk: "#f5f5f5",
    page: "#191919",
  },
  backdrop: [],
};

export function useIncognitoTheme(): void {
  const sheet = document.createElement("style");
  document.head.append(sheet);
  createEffect(() => {
    const look = settings()?.look ?? LOOK;
    const solid =
      settings()?.reduceTransparency ||
      matchMedia("(prefers-reduced-transparency: reduce)").matches;
    const root = document.documentElement;
    root.dataset.theme = "dark";
    root.dataset.motion = look.motion;
    root.dataset.density = look.density;
    root.toggleAttribute("data-solid", solid);
    // The accent stays grey, whatever it is elsewhere.
    sheet.textContent = rule(themeVars(INCOGNITO, { ...look, accent: null }, solid));
  });
}
