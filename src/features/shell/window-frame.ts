/**
 * The window itself, as the interface sees it: maximized, fullscreen, what the pointer is doing
 * with a caption button, and a page that has gone fullscreen.
 */
import { createEffect, createSignal, onCleanup, onMount, on as track } from "solid-js";
import { previewTabId, session, workspace } from "../../lib/app-state";
import type { CaptionPart, FrameState } from "../../lib/commands/system";
import { call, on } from "../../lib/ipc";

export const [frameState, setFrameState] = createSignal<FrameState>({
  maximized: false,
  fullscreen: false,
  focused: true,
});
export const [caption, setCaption] = createSignal<{
  hover: CaptionPart | null;
  pressed: CaptionPart | null;
}>({ hover: null, pressed: null });
/** The tab whose page is showing something of its own fullscreen. */
export const [pageFullscreen, setPageFullscreen] = createSignal<string | null>(null);

const quietly = (done: Promise<unknown>) => void done.catch(() => {});

/** Set when a page made the window fullscreen, so leaving the page's also leaves the window's. */
let forPage = false;

function fill(on: boolean): void {
  setFrameState((s) => ({ ...s, fullscreen: on }));
  quietly(call("frame_fullscreen", { on }));
}

function leftPage(): void {
  setPageFullscreen(null);
  if (forPage) fill(false);
  forPage = false;
}

export function onPageFullscreen({ tabId, on }: { tabId: string; on: boolean }): void {
  if (!on) {
    if (pageFullscreen() === tabId) leftPage();
    return;
  }
  setPageFullscreen(tabId);
  if (!frameState().fullscreen) {
    forPage = true;
    fill(true);
  }
}

/** Takes the page out of its fullscreen, when the person looks elsewhere. */
export function endPageFullscreen(): void {
  const id = pageFullscreen();
  if (!id) return;
  quietly(call("frame_end_page_fullscreen", { id }));
  leftPage();
}

export function toggleFullscreen(): void {
  if (pageFullscreen()) endPageFullscreen();
  else fill(!frameState().fullscreen);
}

/** The window's own keys. Returns false for any other. */
export function windowCombo(combo: string): boolean {
  if (combo === "f11") toggleFullscreen();
  else if (combo === "alt+space") quietly(call("frame_menu", {}));
  else return false;
  return true;
}

/** How far a press moves before it is a drag, in pixels. */
const DRAG = 4;

/** Moves the window with the pointer once a press has moved far enough to be a drag. */
function carry(from: PointerEvent): void {
  if (from.button !== 0 || from.pointerType === "touch") return;
  const over = new AbortController();
  const { signal } = over;
  const move = (e: PointerEvent) => {
    const held = (e.buttons & 1) === 1;
    if (held && Math.hypot(e.clientX - from.clientX, e.clientY - from.clientY) < DRAG) return;
    over.abort();
    if (held) quietly(call("frame_drag"));
  };
  window.addEventListener("pointermove", move, { signal });
  window.addEventListener("pointerup", () => over.abort(), { signal });
  window.addEventListener("pointercancel", () => over.abort(), { signal });
}
const maximize = () => quietly(call("frame_action", { action: "maximize" }));

/**
 * Lets the empty part of an element move the window and maximize it with a double click. A
 * draggable region would do so too, but keeps the right click from the interface.
 */
export function movesWindow(element: HTMLElement): void {
  element.addEventListener("pointerdown", (from) => {
    if (from.target === element) carry(from);
  });
  element.addEventListener("dblclick", (e) => {
    if (e.target === element) maximize();
  });
}

/** Whether something lies in a draggable region, which the nearest element with a say decides. */
function inRegion(target: EventTarget | null): boolean {
  for (let at = target instanceof Element ? target : null; at; at = at.parentElement) {
    const says = getComputedStyle(at).getPropertyValue("app-region");
    if (says === "drag" || says === "no-drag") return says === "drag";
  }
  return false;
}

/**
 * Does what a draggable region is for. WebView2 does it by itself and keeps these events from the
 * page. Nagi's own Chromium knows the regions and leaves them to the page.
 */
function heedRegions(signal: AbortSignal): void {
  const within = (act: (e: MouseEvent) => void) => (e: MouseEvent) => {
    if (!e.defaultPrevented && inRegion(e.target)) act(e);
  };
  const menu = (e: MouseEvent) => {
    e.preventDefault();
    const [x, y] = [e.clientX, e.clientY].map((at) => Math.round(at * devicePixelRatio));
    quietly(call("frame_menu", { x, y }));
  };
  document.addEventListener("pointerdown", (e) => inRegion(e.target) && carry(e), { signal });
  document.addEventListener("dblclick", within(maximize), { signal });
  document.addEventListener("contextmenu", within(menu), { signal });
}

/** Follows the window for as long as the app is on screen. */
export function useWindowFrame(): void {
  onMount(() => {
    const stops = [
      on("frame:state", setFrameState),
      on("frame:caption", setCaption),
      on("frame:page-fullscreen", onPageFullscreen),
    ];
    void call("frame_state")
      .then((now) => now && setFrameState(now))
      .catch(() => {});
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const combo = e.key === "F11" ? "f11" : e.altKey && e.code === "Space" ? "alt+space" : null;
      if (combo && windowCombo(combo)) e.preventDefault();
    };
    addEventListener("keydown", key, true);
    const regions = new AbortController();
    heedRegions(regions.signal);
    onCleanup(() => {
      regions.abort();
      removeEventListener("keydown", key, true);
      for (const stop of stops) void stop.then((off) => off());
    });
  });

  createEffect(() => {
    document.documentElement.toggleAttribute("data-fullscreen", frameState().fullscreen);
  });
  // A page that is no longer on screen cannot stay fullscreen.
  createEffect(
    track(
      [workspace, () => session.activeTabId, () => session.splitTabId, previewTabId],
      () => {
        const id = pageFullscreen();
        if (id && ![session.activeTabId, session.splitTabId, previewTabId()].includes(id))
          endPageFullscreen();
      },
      { defer: true },
    ),
  );
}
