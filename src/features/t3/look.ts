import { createEffect, on } from "solid-js";
import { settings, workspaces } from "../../lib/app-state";
import type { T3Look } from "../../lib/commands/t3";
import { call } from "../../lib/ipc";
import { isAway } from "../../lib/windows";
import { waitingModes } from "../shell/rail";
import { INTERNET, lookOf, spaceHere, spaceOf } from "../spaces/state";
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
  "float-edge",
  "float-fill",
  "float-focus",
  "float-ink",
  "float-ink-2",
  "float-raised",
  "float-shadow-small",
  "focus",
  "font-code",
  "font-ui",
  "hover",
  "ink",
  "ink-2",
  "ink-3",
  "lift-small",
  "line",
  "on-accent",
  "press",
  "raised",
  "radius-sheet",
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

/** What the switch in the page offers. In a window of its own there is nothing to switch to. */
function modes(): T3Look["modes"] {
  if (isAway("build")) return [];
  const waiting = waitingModes();
  return (["browse", "research"] as const).map((name) => ({ name, waits: !!waiting[name] }));
}

/** What does not belong to the mode the person is in. Browsing as usual has no projects. */
function aside(): string[] {
  const here = spaceHere()?.id ?? INTERNET;
  return workspaces()
    .filter(
      (w) =>
        w.path !== null &&
        (lookOf(w.id).archivedAt !== null || (here !== INTERNET && spaceOf(w)?.id !== here)),
    )
    .map((w) => w.id);
}

/** The assistant of the settings for builds, or else the one for questions. */
const usual = () => settings()?.ai?.buildProvider ?? settings()?.ai?.askProvider ?? null;

/** Has Build wear Nagi's theme, from its first picture on and with every change. */
export function followLook(): void {
  createEffect(
    on([painted, modes, aside, usual], ([, offered, others, first]) => {
      const look = { ...lookNow(), modes: offered, aside: others, usual: first };
      void call("t3_look", { look }).catch(() => {});
    }),
  );
}
