/** Nagi's own windows beside the main one: tabs pulled out of it, and a mode in its own window. */
import type { Layout, SessionState, TabRuntime } from "../contracts";

/** A window beside the main one. Without a mode it has tabs only. */
export interface ExtraWindow {
  label: string;
  mode: Layout | null;
}

/** What is taken out into a window. */
export type Carried = { kind: "tab"; id: string } | { kind: "mode"; mode: Layout };

/** What a new window starts from. */
export interface WindowStart {
  workspaceId: string;
  session: SessionState;
  /** Its paper, as `#rrggbb`. */
  paper: string;
  /** Whether it may grow and fade. */
  moves: boolean;
}

/** What is carried, as it looks. All in physical pixels. */
export interface CarryPicture {
  width: number;
  height: number;
  /** Red, green, blue and alpha of each pixel, in base64. */
  pixels: string;
  /** Where the pointer holds it. */
  grip: [x: number, y: number];
  /** The thing itself, without its shadow: left, top, width, height. */
  card: [left: number, top: number, width: number, height: number];
  radius: number;
}

export interface Spot {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CarryAt {
  what: Carried;
  x: number;
  y: number;
}

export type PrivateAction =
  | { kind: "create" | "close" | "hide" | "focus" | "back" | "forward" | "stop" | "reload" }
  | { kind: "navigate"; url: string }
  | {
      kind: "show";
      bounds: { x: number; y: number; width: number; height: number; scale: number };
    };

export interface PrivatePage {
  id: number;
  url: string;
  title: string;
  loading: boolean;
  back: boolean;
  forward: boolean;
}

export interface WindowCommands {
  incognito_open: [{ url: string | null }, null];
  incognito_start: [undefined, string | null];
  incognito_page: [{ id: number; action: PrivateAction }, null];
  /** What the window that asks is there for. Null in the main one. */
  window_about: [
    undefined,
    (ExtraWindow & { workspaceId: string; session: SessionState | null }) | null,
  ];
  window_list: [undefined, ExtraWindow[]];
  /** What the taskbar calls this window. The main one keeps its name. */
  window_name: [{ name: string }, null];
  /** Where this window takes tabs and modes that are carried to it, in physical pixels. */
  window_bars: [{ bars: { tabs: Spot | null; modes: Spot | null } }, null];
  /** Moves something into a window of its own, beside where it was. */
  window_open: [{ what: Carried; begin: WindowStart }, null];
  /** Answers `window:leave`: everything is saved, or `stay` when something needs an answer. */
  window_leave: [{ stay: boolean }, null];
  /** Closes every other window after it has saved. Their tabs stay open. */
  windows_home: [undefined, boolean];
  window_bring_back: [{ mode: Layout }, null];
  /** Brings the window with a mode to the front, with something to do for its interface. */
  window_hand: [{ mode: Layout | null; task: unknown }, null];
  /** Puts a tab that was pulled out back among the others, where Browse is. */
  window_send_home: [{ id: string }, null];
  /** The state of every page in this window. */
  window_pages: [undefined, TabRuntime[]];
  /** Lifts a tab or a mode out of the window. Its picture follows the pointer. */
  carry_begin: [{ what: Carried; picture: CarryPicture; x: number; y: number }, null];
  carry_picture: [{ picture: CarryPicture }, null];
  carry_move: [{ x: number; y: number }, null];
  carry_cancel: [undefined, null];
  /** Lets go. Over a window that takes it, it goes there. Anywhere else it becomes a window. */
  carry_drop: [{ begin: WindowStart; x: number; y: number }, null];
}

export interface WindowEvents {
  "incognito:page": {
    id: number;
    change: Partial<Omit<PrivatePage, "id">> & { close?: boolean; popup?: string; combo?: string };
  };
  /** Windows have come or gone, or tabs have changed windows. */
  "windows:changed": ExtraWindow[];
  /** The window with another mode has gone to another project. */
  "windows:project": { workspaceId: string };
  /** Save, then answer with `window_leave`. `keep` leaves the tabs open. */
  "window:leave": { keep: boolean };
  /** A mode is back in the main window. */
  "window:returned": { mode: Layout };
  "window:task": unknown;
  "settings:changed": unknown;
  /** Something from another window is over a place here that takes it. */
  "carry:over": CarryAt;
  "carry:off": null;
  "carry:arrived": CarryAt;
}
