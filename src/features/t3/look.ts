import { createEffect, on } from "solid-js";
import { call } from "../../lib/ipc";
import { painted } from "../themes";

/** The tokens Build's page is drawn with, see `look.css` in `vendor/t3code/patches`. */
const TOKENS = [
  "accent",
  "accent-hover",
  "added",
  "chrome",
  "control-line",
  "current",
  "danger",
  "field",
  "focus",
  "font-code",
  "font-ui",
  "hover",
  "ink",
  "ink-2",
  "ink-3",
  "line",
  "on-accent",
  "press",
  "raised",
  "removed",
  "said",
  "selected",
  "selection",
  "surface",
];

/** As the window has them now, whatever theme or change of the person they come from. */
export function lookNow(root: HTMLElement = document.documentElement) {
  const style = getComputedStyle(root);
  const tokens: Record<string, string> = {};
  for (const name of TOKENS) {
    const value = style.getPropertyValue(`--${name}`).trim();
    if (value) tokens[name] = value;
  }
  return { dark: root.dataset.theme === "dark", tokens };
}

/** Has Build wear Nagi's theme, from its first picture on and with every change. */
export function followLook(): void {
  createEffect(on(painted, () => void call("t3_look", { look: lookNow() }).catch(() => {})));
}
