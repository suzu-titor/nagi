import { createEffect, type JSX, onCleanup, Show } from "solid-js";
import { overlays } from "../../lib/app-state";
import type { Side } from "../../lib/prefs/frame";
import { holdOverlay, play } from "../../ui";
import { peek, setPeek } from "./view";

const OPEN_AFTER = 80;
const CLOSE_AFTER = 320;

/** Puts the page away while the sidebar lies over it: a native page draws above everything. */
function Held(props: { side: Side; width: number; keys: boolean; children: JSX.Element }) {
  let panel!: HTMLDivElement;
  holdOverlay();
  queueMicrotask(() => {
    const from = props.side === "left" ? "-16px 0" : "16px 0";
    play(
      panel,
      [
        { translate: from, opacity: 0.4 },
        { translate: "0 0", opacity: 1 },
      ],
      "--t-tab",
    );
    if (props.keys) panel.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  });
  return (
    <div ref={panel} class="sh-peek" style={{ width: `${props.width}px` }}>
      {props.children}
    </div>
  );
}

/**
 * The compact sidebar: a sliver at the window's edge that brings it out over the page. It also
 * comes out for the sidebar button, and for Ctrl+B while a page does not have the keyboard. It
 * leaves on Escape or a press elsewhere.
 */
export function EdgeRail(props: { side: Side; width: number; children: JSX.Element }) {
  let root!: HTMLDivElement;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let came: HTMLElement | null = null;
  const cancel = () => clearTimeout(timer);
  /** Something of the sidebar's own is open, such as a menu or a dialog. */
  const busy = () => overlays() > 1;

  const close = () => {
    cancel();
    const back = peek() === "keys" && root.contains(document.activeElement) ? came : null;
    setPeek(null);
    back?.focus();
  };
  const leaving = () => {
    cancel();
    timer = setTimeout(() => (busy() ? leaving() : close()), CLOSE_AFTER);
  };
  const enter = () => {
    cancel();
    if (!peek()) timer = setTimeout(() => setPeek("pointer"), OPEN_AFTER);
  };
  const leave = () => {
    if (peek() === "keys") return;
    if (peek()) leaving();
    else cancel();
  };

  createEffect(() => {
    if (!peek()) return;
    if (!root.contains(document.activeElement)) came = document.activeElement as HTMLElement;
    const outside = (e: PointerEvent) => {
      const at = e.target as Element;
      // The sidebar button answers for itself.
      if (!busy() && !root.contains(at) && !at.closest('[aria-controls="nagi-rail"]')) close();
    };
    document.addEventListener("pointerdown", outside, true);
    onCleanup(() => document.removeEventListener("pointerdown", outside, true));
  });
  onCleanup(() => {
    cancel();
    setPeek(null);
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hears the pointer and Escape for what it holds
    <div
      ref={root}
      class="sh-edge"
      data-side={props.side}
      onPointerEnter={enter}
      onPointerLeave={leave}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented || busy() || !peek()) return;
        e.preventDefault();
        close();
      }}
    >
      <Show when={peek()}>
        <Held side={props.side} width={props.width} keys={peek() === "keys"}>
          {props.children}
        </Held>
      </Show>
    </div>
  );
}
