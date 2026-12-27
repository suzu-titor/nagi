import { field, fill, oneOf } from "./fill";

/** Buttons the person can take off the toolbar. The rest is always there. */
export const TOOLBAR_ITEMS = ["bookmark", "split", "notebook", "ask"] as const;
export type ToolbarItem = (typeof TOOLBAR_ITEMS)[number];
export const SIDES = ["left", "right"] as const;
export type Side = (typeof SIDES)[number];
export const TAB_PLACES = ["left", "top", "right"] as const;
export type TabPlace = (typeof TAB_PLACES)[number];

/** How the window is arranged. */
export interface Frame {
  /** Down the sidebar on one side, or along the top. */
  tabs: TabPlace;
  /** Where the sidebar is while the tabs are along the top. With them at a side it is there. */
  sidebar: Side;
  /** The application rail. */
  apps: Side;
  /** The Ask Nagi panel. */
  ask: Side;
  notebook: Side;
  /** Hides the sidebar until the pointer is at its edge. */
  compact: boolean;
  /** Shorter tabs, which become icons when the strip along the top is full. */
  compactTabs: boolean;
  toolbar: ToolbarItem[];
  /** The password manager's button. Only there with a manager. */
  manager: boolean;
  /** The button of the sticky note, in every mode. */
  note: boolean;
  /** How a split view divides the page area. */
  split: "columns" | "rows";
}

export const FRAME: Frame = {
  tabs: "left",
  sidebar: "left",
  apps: "right",
  ask: "right",
  notebook: "right",
  compact: false,
  compactTabs: false,
  toolbar: [...TOOLBAR_ITEMS],
  manager: true,
  note: true,
  split: "columns",
};

/** The side the sidebar, with its tabs or without them, is on. */
export const sidebarSide = (frame: Frame): Side =>
  frame.tabs === "top" ? frame.sidebar : frame.tabs;

/** Moving the tabs to a side takes the sidebar along. Along the top, the sidebar stays put. */
export const moveTabs = (frame: Frame, tabs: TabPlace): Partial<Frame> => ({
  tabs,
  sidebar: tabs === "top" ? sidebarSide(frame) : tabs,
});

/**
 * @param apps the saved `apps` section, where 0.3.0 kept the side of the rail.
 */
export function normalizeFrame(saved: unknown, apps?: unknown): Frame {
  const frame = fill(FRAME, saved);
  const sidebar = oneOf(SIDES, frame.sidebar, FRAME.sidebar);
  // 0.3.0 said only whether the tabs were in the sidebar ("side"), and on which side that was.
  const tabs = oneOf(TAB_PLACES, field(saved, "tabs") as TabPlace, sidebar);
  return {
    ...frame,
    tabs,
    sidebar: tabs === "top" ? sidebar : tabs,
    apps: oneOf(
      SIDES,
      (field(saved, "apps") ?? field(apps, "side")) as Side,
      // A rail never chosen starts on the right.
      FRAME.apps,
    ),
    ask: oneOf(SIDES, frame.ask, FRAME.ask),
    notebook: oneOf(SIDES, frame.notebook, FRAME.notebook),
    toolbar: TOOLBAR_ITEMS.filter((item) => frame.toolbar.includes(item)),
    split: oneOf(["columns", "rows"], frame.split, FRAME.split),
  };
}
