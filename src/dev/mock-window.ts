/** MOCK BACKEND for the window's frame. A browser tab has no frame of its own, so it pretends. */
import { emit } from "@tauri-apps/api/event";
import type { FrameState } from "../lib/commands/system";
import type { Handlers } from "./mock-tools";

export function windowHandlers(): Handlers {
  const state: FrameState = { maximized: false, fullscreen: false, focused: true };
  const say = () => void emit("frame:state", { ...state });
  return {
    frame_state: () => ({ ...state }),
    frame_seen: () => true,
    frame_buttons: () => null,
    frame_menu: () => null,
    frame_drag: () => null,
    frame_end_page_fullscreen: () => null,
    frame_corners: () => null,
    frame_hole: () => null,
    frame_pointer: () => null,
    frame_under: () => false,
    frame_painted: () => true,
    frame_action: ({ action }) => {
      if (action === "maximize") {
        state.maximized = !state.maximized;
        say();
      }
      return null;
    },
    incognito_open: () => null,
    incognito_start: () => ({ window: "win-1", open: [] }),
    incognito_page: ({ id, action }) => {
      const { kind, url } = action as { kind: string; url?: string };
      if (kind === "navigate" && url) {
        const title = new URL(url).pathname.slice(1).replaceAll("-", " ") || new URL(url).host;
        const change = { url, title, back: true, loading: false };
        setTimeout(() => void emit("incognito:page", { id, change }), 60);
      }
      return null;
    },
    window_about: () => null,
    window_list: () => [],
    window_name: () => null,
    window_pages: () => [],
    window_bars: () => null,
    window_hand: () => null,
    windows_home: () => true,
    frame_fullscreen: ({ on }) => {
      state.fullscreen = on === true;
      say();
      return null;
    },
  };
}
