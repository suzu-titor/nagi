/**
 * Every shortcut Nagi has, the keys each one has now, and the window's keyboard. Changed
 * keys are saved in `settings.keys`: an action's combos separated by spaces, or null
 * for none. An action that is not there keeps the keys listed here.
 */
import { session, settings } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { isMac } from "../../lib/platform";
import { modalOpen } from "../../ui/overlay";
import { settingsOpen } from "../settings/state";
import { windowCombo } from "./window-frame";

export type ShortcutId =
  | "address"
  | "newTab"
  | "incognito"
  | "closeTab"
  | "reopenTab"
  | "nextTab"
  | "previousTab"
  | "reload"
  | "back"
  | "forward"
  | "history"
  | "bookmarks"
  | "find"
  | "findNext"
  | "findPrevious"
  | "zoomIn"
  | "zoomOut"
  | "zoomReset"
  | "palette"
  | "ask"
  | "note"
  | "dictate"
  | "split"
  | "rail"
  | `mode${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | "modeBefore"
  | "nextRegion"
  | "previousRegion"
  | "settings"
  | `tab${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | "appRail"
  | `app${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | "buildTerminal"
  | "buildPanel"
  | "buildMaximize"
  | "buildDetails"
  | "buildDiff"
  | "buildReopenTab"
  | "buildGoToFile"
  | "buildSearchFiles"
  | "buildFindThread"
  | "buildNewThread"
  | "buildNewThreadProject"
  | "buildOpenIn"
  | "buildSettle"
  | "buildPin"
  | "buildModel"
  | "buildEffort"
  | "buildEffortLess"
  | "buildEffortMore"
  | "buildPermissions"
  | "buildWorkspace"
  | "buildBranch"
  | "buildNextThread"
  | "buildPrevThread"
  | `buildThread${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`;

export type ShortcutGroup =
  "Pages" | "Tabs" | "Window" | "Go to a tab" | "Modes" | "Apps" | "Build";
export type ShortcutScope = "global" | "build";

export interface KeyAction {
  id: ShortcutId;
  label: string;
  group: ShortcutGroup;
  keys: readonly string[];
  /** Present when this shortcut applies only while Build has focus and no web page does. */
  when?: "build";
}

const forPlatform = (keys: string[]) =>
  isMac() ? keys.map((combo) => combo.replace(/(^|\+)ctrl(\+|$)/g, "$1meta$2")) : keys;

const action = (
  id: ShortcutId,
  label: string,
  group: ShortcutGroup,
  ...keys: string[]
): KeyAction => ({ id, label, group, keys: forPlatform(keys) });

const buildAction = (id: ShortcutId, label: string, ...keys: string[]): KeyAction => ({
  id,
  label,
  group: "Build",
  keys,
  when: "build",
});

export const KEY_ACTIONS: readonly KeyAction[] = [
  action("address", "Go to the address field", "Pages", "ctrl+l"),
  action("back", "Back", "Pages", "alt+left"),
  action("forward", "Forward", "Pages", "alt+right"),
  action("reload", "Reload the page", "Pages", "ctrl+r", "f5"),
  action("history", "Open history", "Pages", "ctrl+h"),
  action("bookmarks", "Open bookmarks", "Pages", "ctrl+shift+o"),
  action("find", "Find in page", "Pages", "ctrl+f"),
  action("findNext", "Next match", "Pages", "f3"),
  action("findPrevious", "Previous match", "Pages", "shift+f3"),
  action("zoomIn", "Zoom in", "Pages", "ctrl+=", "ctrl+shift+="),
  action("zoomOut", "Zoom out", "Pages", "ctrl+-"),
  action("zoomReset", "Reset zoom", "Pages", "ctrl+0"),
  action("incognito", "New incognito window", "Window", "ctrl+shift+n"),
  action("newTab", "New tab", "Tabs", "ctrl+t"),
  action("closeTab", "Close tab", "Tabs", "ctrl+w"),
  action("reopenTab", "Reopen closed tab", "Tabs", "ctrl+shift+t"),
  action("nextTab", "Next tab", "Tabs", "ctrl+tab"),
  action("previousTab", "Previous tab", "Tabs", "ctrl+shift+tab"),
  action("palette", "Search commands", "Window", "ctrl+k"),
  action("dictate", "Start or stop dictation", "Window", "ctrl+shift+m"),
  action("ask", "Ask Nagi", "Window", "ctrl+j"),
  action("note", "Sticky note", "Window", "ctrl+shift+j"),
  action("split", "Split view", "Window", "ctrl+\\"),
  action("rail", "Show or hide the sidebar in Build and compact view", "Window", "ctrl+b"),
  action("nextRegion", "Move to the next area", "Window", "f6"),
  action("previousRegion", "Move to the area before", "Window", "shift+f6"),
  action("settings", "Settings", "Window", "ctrl+,"),
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) =>
    action(`tab${n}`, n === 9 ? "Last tab" : `Tab ${n}`, "Go to a tab", `ctrl+${n}`),
  ),
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) =>
    action(`mode${n}`, `Mode ${n} in the sidebar`, "Modes", `ctrl+shift+${n}`),
  ),
  action("modeBefore", "Go back to where you were", "Modes", "ctrl+shift+`"),
  action("appRail", "Show or hide the app rail", "Apps", "ctrl+alt+0"),
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) =>
    action(`app${n}`, `App ${n} on the rail`, "Apps", `ctrl+alt+${n}`),
  ),
  buildAction("buildTerminal", "Show or hide terminal", "ctrl+j"),
  buildAction("buildPanel", "Show or hide right panel", "ctrl+alt+b"),
  buildAction("buildMaximize", "Maximize right panel", "ctrl+alt+e"),
  buildAction("buildDetails", "Show or hide details card", "ctrl+shift+b"),
  buildAction("buildDiff", "Open Changes", "ctrl+d"),
  buildAction("buildReopenTab", "Reopen closed tool tab", "ctrl+shift+t"),
  buildAction("buildGoToFile", "Go to file", "ctrl+p"),
  buildAction("buildSearchFiles", "Search in project", "ctrl+shift+f"),
  buildAction("buildFindThread", "Find in conversation", "ctrl+f"),
  buildAction("buildNewThread", "New conversation", "ctrl+n", "ctrl+shift+o"),
  buildAction("buildNewThreadProject", "New conversation in this project", "ctrl+shift+n"),
  buildAction("buildOpenIn", "Open folder in editor", "ctrl+o"),
  buildAction("buildSettle", "Settle conversation", "ctrl+shift+s"),
  buildAction("buildPin", "Pin conversation", "ctrl+shift+p"),
  buildAction("buildModel", "Choose model", "ctrl+shift+m"),
  buildAction("buildEffort", "Choose effort", "ctrl+shift+e"),
  buildAction("buildEffortLess", "Less effort", "ctrl+shift+,"),
  buildAction("buildEffortMore", "More effort", "ctrl+shift+."),
  buildAction("buildPermissions", "Choose permissions", "ctrl+shift+a"),
  buildAction("buildWorkspace", "Choose work place", "ctrl+shift+x"),
  buildAction("buildBranch", "Switch branch", "ctrl+shift+g"),
  buildAction("buildNextThread", "Next conversation", "ctrl+tab"),
  buildAction("buildPrevThread", "Previous conversation", "ctrl+shift+tab"),
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) =>
    buildAction(`buildThread${n}`, `Conversation ${n}`, `ctrl+${n}`),
  ),
];

export type KeyOverrides = Readonly<Record<string, string | null>>;

/** The window's own keys. Pages hand them over too, and they can't be changed. */
export const WINDOW_KEYS = ["f11", "alt+space"] as const;

/** Finding and zooming, which an app and a PDF do with WebView2's own keys. */
export const PAGE_TOOLS: ReadonlySet<ShortcutId> = new Set([
  "find",
  "findNext",
  "findPrevious",
  "zoomIn",
  "zoomOut",
  "zoomReset",
]);

/**
 * A page answers these itself, and some use them for their own things, such as saving a
 * document. So they are never taken from a page, only heard from Nagi's own controls.
 */
export const PAGE_KEYS: Readonly<Record<string, PageTool>> = {
  "ctrl+p": "print",
  "ctrl+s": "save",
  f12: "inspect",
};
export type PageTool = "print" | "save" | "inspect";

type Numbered = `${"tab" | "app" | "mode" | "buildThread"}${number}`;

/**
 * `fromPage` is true when a web page had the keyboard, and `tabId` names it if it was a tab's.
 * Return false to leave the key alone.
 */
export type ShortcutHandlers = Record<
  Exclude<ShortcutId, Numbered>,
  (from: { fromPage: boolean; tabId: string | null }) => unknown
> & {
  /** 1 to 8 count from the first tab. 9 is always the last. */
  tabNumber: (n: number) => void;
  /** Returns false when the rail has no app at that place. */
  appNumber: (n: number) => unknown;
  /** Returns false when there is no mode at that place. */
  modeNumber: (n: number) => unknown;
  /** 1 to 9 jump to the first nine conversations in Build. */
  buildThreadNumber: (n: number) => unknown;
  /** Returns false when there is no page to do it with. */
  pageTool: (tool: PageTool) => unknown;
};

/** "tab3", "app3", "mode3" and "buildThread3" go to one handler each, with their number. */
const NUMBERED = /^(tab|app|mode|buildThread)(\d)$/;

/** These put the keyboard in Nagi's own interface. */
const TAKES_FOCUS = new Set<ShortcutId>([
  "address",
  "palette",
  "nextRegion",
  "previousRegion",
  "ask",
  "note",
  "dictate",
  "settings",
  "history",
  "bookmarks",
  "find",
]);

const ORDER = ["ctrl", "alt", "shift", "meta"];
const ALIASES: Record<string, string> = {
  control: "ctrl",
  arrowleft: "left",
  arrowright: "right",
  arrowup: "up",
  arrowdown: "down",
  backslash: "\\",
  esc: "escape",
};
/** Keys that move with the layout or Shift are named by where they are. */
const BY_POSITION: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
  NumpadMultiply: "numpad",
  NumpadDivide: "numpad",
  NumpadDecimal: "numpad",
};

/** Plus is the key of "=" and minus its own, wherever a layout or the number pad has them. */
const BY_SIGN: Record<string, string> = { "+": "=", "-": "-" };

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

type KeyPress = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

export function comboFromEvent(e: KeyPress): string {
  // Physical digits and punctuation, so layouts that shift or move them still work.
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1];
  // A layout without Latin letters still has the letter keys where they are.
  const letter = /^[a-z]$/i.test(e.key) ? undefined : /^Key([A-Z])$/.exec(e.code)?.[1];
  const key =
    digit ?? BY_SIGN[e.key] ?? BY_POSITION[e.code] ?? letter ?? (e.key === " " ? "space" : e.key);
  const mods = [e.ctrlKey && "ctrl", e.altKey && "alt", e.shiftKey && "shift", e.metaKey && "meta"];
  return normalizeCombo([...mods.filter(Boolean), key].join("+"));
}

const USABLE =
  /^([a-z0-9]|f([1-9]|1\d|2[0-4])|[,./;'[\]\\\-=`]|tab|enter|escape|space|backspace|delete|insert|home|end|pageup|pagedown|left|right|up|down)$/;

/** Why these keys cannot be a shortcut, in words for the person, or null. */
export function reservedReason(combo: string): string | null {
  const parts = normalizeCombo(combo).split("+");
  const key = parts.at(-1) ?? "";
  const joined = parts.join("+");
  const has = (m: string) => parts.slice(0, -1).includes(m);
  if (has("meta") && !isMac()) return "The Windows key belongs to Windows.";
  if (!USABLE.test(key)) return "That key can't be used.";
  if (
    /^(alt\+f4|alt\+(shift\+)?tab|alt\+escape|ctrl\+(shift\+)?escape|alt\+space|ctrl\+alt\+(delete|tab))$/.test(
      joined,
    )
  )
    return "Windows keeps these keys.";
  if (key === "f11") return "F11 is kept for full screen.";
  if (joined === "shift+f10") return "Shift+F10 opens menus.";
  if (!has("ctrl") && !has("alt") && !has("meta") && !/^f\d+$/.test(key))
    return isMac()
      ? "Add Command, Ctrl or Alt, so typing still works."
      : "Add Ctrl or Alt, so typing still works.";
  if (has("ctrl") && has("alt") && key.length === 1)
    return "Ctrl+Alt types characters on many keyboards.";
  if (/^(ctrl\+[acvxyz]|ctrl\+shift\+[vz]|ctrl\+insert|shift\+(insert|delete))$/.test(joined))
    return "These keys are kept for copying, pasting and undo.";
  if (/^ctrl\+(shift\+)?(left|right|up|down|home|end|backspace|delete|enter)$/.test(joined))
    return "These keys are kept for moving through text.";
  return null;
}

const usable = (saved: string) =>
  saved
    .split(" ")
    .filter(Boolean)
    .map(normalizeCombo)
    .filter((combo) => reservedReason(combo) === null);

const scopeOf = (a: KeyAction): ShortcutScope => a.when ?? "global";
const actionById = (id: ShortcutId) => KEY_ACTIONS.find((a) => a.id === id);

/** Combo to action within one scope. Keys the person chose win over keys that came with Nagi. */
export function keymap(
  overrides: KeyOverrides = settings()?.keys ?? {},
  scope: ShortcutScope = "global",
): Map<string, ShortcutId> {
  const map = new Map<string, ShortcutId>();
  const scoped = KEY_ACTIONS.filter((a) => scopeOf(a) === scope);
  const changed = (a: KeyAction) => Object.hasOwn(overrides, a.id);
  for (const chosen of [true, false]) {
    for (const a of scoped) {
      if (changed(a) !== chosen) continue;
      for (const combo of chosen ? usable(overrides[a.id] ?? "") : a.keys) {
        if (!map.has(combo)) map.set(combo, a.id);
      }
    }
  }
  return map;
}

/** The keys an action has now. */
export function combosOf(id: ShortcutId, overrides?: KeyOverrides): string[] {
  const target = actionById(id);
  const scope = target ? scopeOf(target) : "global";
  return [...keymap(overrides, scope)].filter(([, owner]) => owner === id).map(([combo]) => combo);
}

export function shortcutFor(
  combo: string,
  scope: ShortcutScope = "global",
): ShortcutId | undefined {
  return keymap(undefined, scope).get(normalizeCombo(combo));
}

const NAMES: Record<string, string> = {
  ctrl: "Ctrl",
  alt: "Alt",
  shift: "Shift",
  meta: isMac() ? "Cmd" : "Win",
  left: "Left",
  right: "Right",
  up: "Up",
  down: "Down",
  pageup: "Page Up",
  pagedown: "Page Down",
  space: "Space",
  tab: "Tab",
  enter: "Enter",
  escape: "Esc",
  backspace: "Backspace",
  delete: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
};

/** "ctrl+shift+t" as people read it: "Ctrl+Shift+T". */
export function formatCombo(combo: string): string {
  return normalizeCombo(combo)
    .split("+")
    .map((part) => NAMES[part] ?? part.toUpperCase())
    .join("+");
}

/** For a tooltip or menu: the first keys of an action, or nothing if it has none. */
export function keysOf(id: ShortcutId): string | undefined {
  const first = combosOf(id)[0];
  return first === undefined ? undefined : formatCombo(first);
}

const defaults = (id: ShortcutId) => KEY_ACTIONS.find((a) => a.id === id)?.keys ?? [];
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((combo, i) => combo === b[i]);

/**
 * The overrides with `id` given exactly `combos`, and those combos taken off whoever
 * had them. An action back on its own keys is not recorded at all.
 */
export function withKeys(
  overrides: KeyOverrides,
  id: ShortcutId,
  combos: readonly string[],
): Record<string, string | null> {
  const next: Record<string, string | null> = { ...overrides };
  const set = (target: ShortcutId, keys: readonly string[]) => {
    if (same(keys, defaults(target))) delete next[target];
    else next[target] = keys.length ? keys.join(" ") : null;
  };
  const wanted = combos.map(normalizeCombo);
  const target = actionById(id);
  const scope = target ? scopeOf(target) : "global";
  const map = keymap(overrides, scope);
  for (const combo of wanted) {
    const owner = map.get(combo);
    if (owner && owner !== id)
      set(
        owner,
        combosOf(owner, overrides).filter((c) => !wanted.includes(c)),
      );
  }
  set(id, wanted);
  return next;
}

/** Who else has any of these keys now, in the same scope. */
export function keyOwners(
  overrides: KeyOverrides,
  id: ShortcutId,
  combos: readonly string[],
): { combo: string; owner: KeyAction }[] {
  const target = actionById(id);
  const scope = target ? scopeOf(target) : "global";
  const map = keymap(overrides, scope);
  return combos.flatMap((combo) => {
    const owner = KEY_ACTIONS.find((a) => a.id === map.get(normalizeCombo(combo)));
    return owner && owner.id !== id ? [{ combo: normalizeCombo(combo), owner }] : [];
  });
}

const bound = new Set<Partial<ShortcutHandlers>>();
let recorder: ((e: KeyboardEvent) => void) | null = null;
let listeners = 0;

function handlerFor(id: ShortcutId): Partial<ShortcutHandlers> | undefined {
  const kind = NUMBERED.exec(id)?.[1];
  const name = kind
    ? (`${kind}Number` as "tabNumber" | "appNumber" | "modeNumber" | "buildThreadNumber")
    : (id as keyof ShortcutHandlers);
  return [...bound].reverse().find((handlers) => handlers[name]);
}

/** Keys of the page, pressed while something of Nagi's has the keyboard. */
function askPage(combo: string, target: Element | null): boolean {
  const tool = PAGE_KEYS[combo];
  // Editors and terminals have their own use for them.
  if (!tool || target?.closest(".xterm, .cm-editor") || settingsOpen() || modalOpen()) return false;
  const handlers = [...bound].reverse().find((h) => h.pageTool);
  return !!handlers && handlers.pageTool?.(tool) !== false;
}

function dispatch(id: ShortcutId, fromPage: boolean, tabId: string | null = null): boolean {
  const handlers = handlerFor(id);
  if (!handlers) return false;
  // Behind Settings or a dialog, tabs and pages must not change unseen.
  if (settingsOpen() || (modalOpen() && id !== "palette")) return true;
  if (fromPage && TAKES_FOCUS.has(id)) void call("browser_focus_ui").catch(() => {});
  const [, kind, number] = NUMBERED.exec(id) ?? [];
  if (kind === "tab") handlers.tabNumber?.(Number(number));
  else if (kind === "app") return handlers.appNumber?.(Number(number)) !== false;
  else if (kind === "mode") return handlers.modeNumber?.(Number(number)) !== false;
  else if (kind === "buildThread") return handlers.buildThreadNumber?.(Number(number)) !== false;
  else
    return (
      handlers[id as Exclude<ShortcutId, Numbered>]?.({
        fromPage,
        tabId,
      }) !== false
    );
  return true;
}

/**
 * Runs a combo such as "ctrl+l". The native side forwards these when a page has
 * the keyboard. Build-only shortcuts never run from a web page.
 */
export function runCombo(combo: string, tabId: string | null = null): boolean {
  if (windowCombo(normalizeCombo(combo))) return true;
  const id = shortcutFor(combo, "global");
  return id ? dispatch(id, true, tabId) : false;
}

/** Combos a shell or command-line program needs for itself. */
const TERMINAL_KEEPS = /^(ctrl|alt)\+([a-z]|\\|\[|\]|\/)$/;
/** Build frame combos that still work while a terminal is focused. */
const TERMINAL_ALLOWS = new Set<ShortcutId>([
  "buildTerminal",
  "buildPanel",
  "buildMaximize",
  "buildDetails",
  "palette",
  "rail",
]);

function listen(e: KeyboardEvent): void {
  if (e.isComposing) return;
  if (recorder) {
    e.preventDefault();
    e.stopPropagation();
    recorder(e);
    return;
  }
  // Right Alt types characters on many keyboards, and reports Ctrl and Alt.
  if (e.defaultPrevented || e.getModifierState?.("AltGraph")) return;
  const combo = comboFromEvent(e);
  const target = e.target instanceof Element ? e.target : null;
  const inTerminal = !!target?.closest(".xterm");
  const inCode = !!target?.closest(".build-code");
  const inBuild = session.layout === "build" && !settingsOpen();

  // Build-scoped shortcuts apply only while Build has focus and no web page does.
  if (inBuild) {
    const buildId = shortcutFor(combo, "build");
    if (buildId) {
      if (inTerminal && !TERMINAL_ALLOWS.has(buildId)) return;
      if (inCode && buildId === "buildFindThread") return;
      if (dispatch(buildId, false)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }
  }

  const id = shortcutFor(combo, "global");
  if (!id) {
    if (!askPage(combo, target)) return;
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  if (inTerminal && TERMINAL_KEEPS.test(combo) && !TERMINAL_ALLOWS.has(id)) return;
  // A notebook page asks about the text right there, and does so itself.
  const writing = target?.closest(".cm-editor") && !inCode;
  if (writing && id === "ask") return;
  // The code editor finds in the file, and has its own keys for it.
  if (inCode && /^find/.test(id)) return;
  if (!dispatch(id, false)) return;
  e.preventDefault();
  e.stopPropagation();
}

function watch(): () => void {
  // Capture, so editors do not swallow window-level shortcuts first.
  if (listeners++ === 0) addEventListener("keydown", listen, true);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (--listeners === 0) removeEventListener("keydown", listen, true);
  };
}

/** Connects handlers to the window's keyboard. Returns a disconnect function. */
export function bindShortcuts(handlers: Partial<ShortcutHandlers>): () => void {
  bound.add(handlers);
  const stop = watch();
  return () => {
    bound.delete(handlers);
    stop();
  };
}

/** Every key press goes to `take` and nowhere else, until the returned function is called. */
export function recordKeys(take: (e: KeyboardEvent) => void): () => void {
  recorder = take;
  const stop = watch();
  return () => {
    if (recorder === take) recorder = null;
    stop();
  };
}
