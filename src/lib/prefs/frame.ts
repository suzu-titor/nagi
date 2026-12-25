import { fill, oneOf } from "./fill";

/** Buttons the person can take off the toolbar. The rest is always there. */
export const TOOLBAR_ITEMS = ["bookmark", "split", "notebook", "ask"] as const;
export type ToolbarItem = (typeof TOOLBAR_ITEMS)[number];
export const SIDES = ["left", "right"] as const;
export type Side = (typeof SIDES)[number];

/** How the window is arranged. */
export interface Frame {
  tabs: "side" | "top";
  /** Where the tabs and conversations are. */
  sidebar: Side;
  /** Hides the sidebar until the mouse is at its edge. */
  compact: boolean;
  toolbar: ToolbarItem[];
  /** How a split view divides the page area. */
  split: "columns" | "rows";
}

export const FRAME: Frame = {
  tabs: "side",
  sidebar: "left",
  compact: false,
  toolbar: [...TOOLBAR_ITEMS],
  split: "columns",
};

export function normalizeFrame(saved: unknown): Frame {
  const frame = fill(FRAME, saved);
  return {
    ...frame,
    tabs: oneOf(["side", "top"], frame.tabs, FRAME.tabs),
    sidebar: oneOf(SIDES, frame.sidebar, FRAME.sidebar),
    toolbar: TOOLBAR_ITEMS.filter((item) => frame.toolbar.includes(item)),
    split: oneOf(["columns", "rows"], frame.split, FRAME.split),
  };
}
