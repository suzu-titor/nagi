/** Keeps the window in step with the chosen theme, the look and Windows. */
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { settings, workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { LOOK, type Look } from "../../lib/prefs/look";
import type { Theme } from "../../lib/theme";
import { crossfade, isCrossing } from "../../ui/motion";
import { modalOpen } from "../../ui/overlay";
import { themeFor } from "./presets";
import { themeVars } from "./vars";
import "./app.css";

/** A theme being edited, shown on the whole window until it is saved or put away. */
export const [draftTheme, setDraftTheme] = createSignal<Theme | null>(null);
/** A slider on its way, shown before it is saved. */
export const [draftLook, setDraftLook] = createSignal<Partial<Look>>({});

/**
 * Counts up each time the window's colours or sizes have changed, for the few parts
 * that read them once instead of through CSS.
 */
export const [painted, setPainted] = createSignal(0);

const [systemDark, setSystemDark] = createSignal(false);
const [systemSolid, setSystemSolid] = createSignal(false);

export { systemSolid };

/** The sky at the top of the window and the ink on it, while the start screen shows one. */
export const [overSky, setOverSky] = createSignal<{
  bar: string;
  ink: string;
  tone: "light" | "dark";
} | null>(null, {
  equals: (a, b) => a?.bar === b?.bar && a?.ink === b?.ink && a?.tone === b?.tone,
});

/** Light or dark, as chosen or as Windows says. */
export function mode(): Theme["base"] {
  const choice = settings()?.theme ?? "system";
  return choice === "system" ? (systemDark() ? "dark" : "light") : choice;
}

export const look = (): Look => ({ ...(settings()?.look ?? LOOK), ...draftLook() });

/** The theme the person has chosen for now. */
export function chosenTheme(): Theme {
  const base = mode();
  const id = base === "dark" ? look().darkTheme : look().lightTheme;
  return themeFor(base, id, settings()?.customThemes ?? []);
}

/** The theme the window wears: the chosen one, or the one being edited. */
export const shownTheme = (): Theme => draftTheme() ?? chosenTheme();

export const solidly = () => (settings()?.reduceTransparency ?? false) || systemSolid();

function sheet(): HTMLStyleElement {
  const found = document.head.querySelector<HTMLStyleElement>("style#nagi-look");
  if (found) return found;
  const made = document.createElement("style");
  made.id = "nagi-look";
  document.head.append(made);
  return made;
}

/** One rule, so the window changes in one step. It outranks every block in tokens.css. */
export const rule = (vars: Record<string, string>) =>
  `:root:root:root{${Object.entries(vars)
    .map(([name, value]) => `--${name}:${value}`)
    .join(";")}}`;

/** Keeps the document's theme, look and title bar in step. Call once, at the top. */
export function useAppearance(): void {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const solid = matchMedia("(prefers-reduced-transparency: reduce)");
  const update = () => {
    setSystemDark(dark.matches);
    setSystemSolid(solid.matches);
  };
  update();
  dark.addEventListener("change", update);
  solid.addEventListener("change", update);
  onCleanup(() => {
    dark.removeEventListener("change", update);
    solid.removeEventListener("change", update);
  });

  const wanted = createMemo(() => {
    const theme = shownTheme();
    const now = look();
    return {
      // Editing changes the window as it goes. Only choosing a theme fades.
      id: draftTheme() ? null : theme.id,
      base: theme.base,
      motion: now.motion,
      density: now.density,
      solid: solidly(),
      backdrop: theme.backdrop.length > 0,
      css: rule(themeVars(theme, now, solidly())),
    };
  });

  let apply = () => {};
  /** The theme on screen, once the settings have said what it is. */
  let shown: string | undefined;
  let editing = false;
  createEffect(() => {
    const next = wanted();
    // The title bar continues whatever is at the top of the window, except under a modal dialog.
    const sky = workspace() || modalOpen() ? null : overSky();
    const [bar, ink] = workspace() ? ["--chrome", "--ink"] : ["--ground", "--ink"];
    // A crossfade calls back later, by when this may have run again.
    apply = () => {
      const root = document.documentElement;
      root.dataset.theme = next.base;
      root.dataset.motion = next.motion;
      root.dataset.density = next.density;
      root.toggleAttribute("data-solid", next.solid);
      root.toggleAttribute("data-backdrop", next.backdrop);
      if (sky) root.dataset.overSky = sky.tone;
      else delete root.dataset.overSky;
      const style = sheet();
      if (style.textContent !== next.css) style.textContent = next.css;
      const computed = getComputedStyle(root);
      const number = (hex: string) => Number.parseInt(hex.trim().slice(1), 16) || 0;
      const colour = (name: string) => number(computed.getPropertyValue(name));
      void call("app_appearance", {
        dark: next.base === "dark",
        bar: sky ? number(sky.bar) : colour(bar),
        ink: sky ? number(sky.ink) : colour(ink),
      }).catch(() => {});
      setPainted((n) => n + 1);
    };
    const changed = !editing && next.id !== null && shown !== undefined && shown !== next.id;
    editing = next.id === null;
    if (settings() && next.id !== null) shown = next.id;
    if (changed && !isCrossing()) crossfade(() => apply());
    else apply();
  });
}
