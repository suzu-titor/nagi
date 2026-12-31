import { createEffect, on } from "solid-js";
import { session, settings, workspaces } from "../../lib/app-state";
import type { T3Look } from "../../lib/commands/t3";
import { call } from "../../lib/ipc";
import { AI } from "../../lib/prefs/ai";
import { sidebarSide } from "../../lib/prefs/frame";
import { isAway } from "../../lib/windows";
import { reducedMotion } from "../../ui";
import { projectDefaults } from "../conversation/project-defaults";
import { providers } from "../providers/state";
import { clampSize } from "../shell/panels";
import { waitingModes } from "../shell/rail";
import { arrangement, standsAt } from "../shell/view";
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
  "t-side",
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

/** A list that hides itself is as wide as the sidebar that does, so the switch stays in its place. */
export const listWidth = () => clampSize("rail", session.panels.browse.rail);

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

/**
 * The assistant of the settings for builds, or else the one for questions. Where none is chosen, it
 * is the one that the settings show as the default: the first that is ready.
 */
const usual = () =>
  settings()?.ai?.buildProvider ??
  settings()?.ai?.askProvider ??
  providers()?.find((p) => p.available)?.id ??
  "claude";
/** "Wait for you before" in the settings, or as the project has it. */
const waits = () =>
  projectDefaults()?.defaultPermission ?? settings()?.ai?.approvals ?? AI.approvals;

const model = () => settings()?.ai?.buildModel ?? null;
const scale = () => settings()?.look?.textSize ?? 1;
/** As in the settings, or else as Windows says. */
const still = () => {
  painted();
  return reducedMotion();
};

const side = () => sidebarSide(arrangement());
const hides = () => arrangement().compact;
/** Where Build's sheet needs no margin of its own, since what stands there has one. */
const flush = () => (["left", "right"] as const).filter(standsAt).join(" ");

/** Has Build wear Nagi's theme and arrangement, from its first picture on and with every change. */
export function followLook(): void {
  let sent = "";
  createEffect(
    on(
      [painted, listWidth, modes, aside, usual, waits, side, hides, model, scale, still, flush],
      (now) => {
        const [, wide, modes, aside, usual, waits, side, hides, model, scale, still, flush] = now;
        const worn = lookNow();
        worn.tokens["list-width"] = `${wide}px`;
        const look = {
          ...{ ...worn, modes, aside, usual, waits, side, hides },
          ...{ model, scale, still, flush },
        };
        // The lists are made anew each time, also when nothing in them has changed.
        const saying = JSON.stringify(look);
        if (saying === sent) return;
        sent = saying;
        void call("t3_look", { look }).catch(() => {});
      },
    ),
  );
}
