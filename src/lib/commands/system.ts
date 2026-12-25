/**
 * The window, browsing data, downloads and site permissions. Command name -> [arguments, result],
 * as in `../contracts.ts`, which includes these.
 */

/** A part of the window's caption that Windows hit tests, over what the interface paints. */
export type CaptionPart = "minimize" | "maximize" | "close";

export interface FrameState {
  maximized: boolean;
  fullscreen: boolean;
  focused: boolean;
}

export interface SystemCommands {
  /** The size of one caption button on screen, in physical pixels. */
  frame_buttons: [{ width: number; height: number }, null];
  frame_state: [undefined, FrameState];
  frame_action: [{ action: CaptionPart }, null];
  /** The window's system menu, at a point of the interface in physical pixels. */
  frame_menu: [{ x?: number; y?: number }, null];
  frame_fullscreen: [{ on: boolean }, null];
  /** Asks a tab's page to leave its own fullscreen. */
  frame_end_page_fullscreen: [{ id: string }, null];
}

export interface SystemEvents {
  "frame:state": FrameState;
  /** What the pointer is doing with a caption button. */
  "frame:caption": { hover: CaptionPart | null; pressed: CaptionPart | null };
  "frame:page-fullscreen": { tabId: string; on: boolean };
}
