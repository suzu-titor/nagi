import { call } from "../../lib/ipc";
import { modalOpen } from "../../ui/overlay";
import { windowCombo } from "./window-frame";

export type ShortcutId =
  | "address"
  | "newTab"
  | "closeTab"
  | "reopenTab"
  | "palette"
  | "nextTab"
  | "previousTab"
  | "reload"
  | "back"
  | "forward"
  | "nextRegion"
  | "previousRegion"
  | "split"
  | "ask"
  | "rail"
  | `tab${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`;

/** `fromPage` is true when a web page had the keyboard. Return false to leave the key alone. */
export type ShortcutHandlers = Record<
  Exclude<ShortcutId, `tab${number}`>,
  (from: { fromPage: boolean }) => unknown
> & {
  /** 1 to 8 count from the first tab. 9 is always the last. */
  tabNumber: (n: number) => void;
};

const COMBOS: Record<string, ShortcutId> = {
  "ctrl+l": "address",
  "ctrl+t": "newTab",
  "ctrl+w": "closeTab",
  "ctrl+shift+t": "reopenTab",
  "ctrl+k": "palette",
  "ctrl+tab": "nextTab",
  "ctrl+shift+tab": "previousTab",
  "ctrl+r": "reload",
  f5: "reload",
  "alt+left": "back",
  "alt+right": "forward",
  f6: "nextRegion",
  "shift+f6": "previousRegion",
  "ctrl+\\": "split",
  "ctrl+j": "ask",
  "ctrl+b": "rail",
  ...Object.fromEntries(
    ([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => [`ctrl+${n}`, `tab${n}` as const]),
  ),
};

/** Combos a shell or command-line program needs for itself. */
const TERMINAL_KEEPS = new Set([
  ...["ctrl+b", "ctrl+j", "ctrl+k", "ctrl+l", "ctrl+r", "ctrl+t", "ctrl+w", "ctrl+\\"],
]);

/** These put the keyboard in Nagi's own interface. */
const TAKES_FOCUS = new Set<ShortcutId>([
  "address",
  "palette",
  "nextRegion",
  "previousRegion",
  "ask",
]);

const ORDER = ["ctrl", "alt", "shift", "meta"];
const ALIASES: Record<string, string> = {
  control: "ctrl",
  arrowleft: "left",
  arrowright: "right",
  backslash: "\\",
};

/** Lowercase, modifiers in a fixed order, so "Shift+Ctrl+T" equals "ctrl+shift+t". */
export function normalizeCombo(combo: string): string {
  const parts = combo
    .toLowerCase()
    .split("+")
    .map((p) => ALIASES[p.trim()] ?? p.trim())
    .filter(Boolean);
  const held = ORDER.filter((m) => parts.includes(m));
  return [...held, ...parts.filter((p) => !ORDER.includes(p))].join("+");
}

export function comboFromEvent(
  e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">,
): string {
  // Physical digits and backslash, so layouts that shift or move them still work.
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1];
  const key = digit ?? (e.code === "Backslash" ? "\\" : e.key);
  const mods = [e.ctrlKey && "ctrl", e.altKey && "alt", e.shiftKey && "shift", e.metaKey && "meta"];
  return normalizeCombo([...mods.filter(Boolean), key].join("+"));
}

export function shortcutFor(combo: string): ShortcutId | undefined {
  return COMBOS[normalizeCombo(combo)];
}

let active: ShortcutHandlers | null = null;

function dispatch(combo: string, fromPage: boolean): boolean {
  const id = shortcutFor(combo);
  if (!id || !active) return false;
  // Behind a dialog, tabs and pages must not change unseen.
  if (modalOpen() && id !== "palette") return true;
  if (fromPage && TAKES_FOCUS.has(id)) void call("browser_focus_ui").catch(() => {});
  const number = /^tab(\d)$/.exec(id)?.[1];
  if (number) active.tabNumber(Number(number));
  else return active[id as Exclude<ShortcutId, `tab${number}`>]({ fromPage }) !== false;
  return true;
}

/**
 * Runs a combo such as "ctrl+l". The native side forwards these when a page has
 * the keyboard. Returns false when nothing handles it.
 */
export function runCombo(combo: string): boolean {
  return windowCombo(normalizeCombo(combo)) || dispatch(combo, true);
}

/** Connects the shell's handlers and the window's keyboard. Returns a disconnect function. */
export function bindShortcuts(handlers: ShortcutHandlers): () => void {
  active = handlers;
  const listen = (e: KeyboardEvent) => {
    if (e.isComposing || e.defaultPrevented) return;
    const combo = comboFromEvent(e);
    if (!shortcutFor(combo)) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest(".xterm") && TERMINAL_KEEPS.has(combo)) return;
    // In a notebook page, Ctrl+J asks about the text right there.
    const writing = target?.closest(".cm-editor") && !target.closest(".build-code");
    if (writing && shortcutFor(combo) === "ask") return;
    if (!dispatch(combo, false)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  // Capture, so editors do not swallow window-level shortcuts first.
  addEventListener("keydown", listen, true);
  return () => {
    removeEventListener("keydown", listen, true);
    if (active === handlers) active = null;
  };
}
