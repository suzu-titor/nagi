/**
 * The switch between Browse, Research and Build. Held for a moment, or pulled away from the
 * others, a mode comes off the switch and becomes a window where it is let go.
 */
import { createSignal, onCleanup, Show } from "solid-js";
import { session } from "../../lib/app-state";
import type { Layout } from "../../lib/contracts";
import { elsewhere, extraWindows, isAway, MODES, ownWindow } from "../../lib/windows";
import { IconButton, type MenuItem, openMenu, Segmented } from "../../ui";
import { LAYOUTS, layoutOf } from "../shell/layouts";
import { goToLayout } from "../shell/navigate";
import { waitingModes } from "../shell/rail";
import { getReady } from "../t3";
import { type Carry, canLeave, carry, openAside, over } from "./carry";
import { bringBack } from "./home";
import { modePicture } from "./picture";
import "./windows.css";

/** Long enough not to happen by itself, and short enough not to be waited for. */
const HOLD = 320;
/** This far beside the switch it comes off at once. */
const PULL = 16;

const beside = (box: DOMRect, e: PointerEvent) =>
  Math.max(
    box.left - e.clientX,
    e.clientX - box.right,
    box.top - e.clientY,
    e.clientY - box.bottom,
  );

/** What can be done with a mode and its window, for its menu and the one with everything. */
export function modeItems(mode: Layout): MenuItem[] {
  const { label } = layoutOf(mode);
  if (ownWindow()?.mode === mode || (isAway(mode) && !ownWindow())) {
    return [
      {
        label: `Bring ${label} back to the main window`,
        icon: "popin",
        onSelect: () => bringBack(mode),
      },
    ];
  }
  if (!canLeave(mode)) return [];
  return [
    {
      label: `Open ${label} in its own window`,
      icon: "popout",
      onSelect: () => void openAside({ kind: "mode", mode }),
    },
  ];
}

export function ModeSwitch() {
  let root!: HTMLDivElement;
  const [held, setHeld] = createSignal<Layout | null>(null);
  const [lifted, setLifted] = createSignal<Layout | null>(null);
  /** The click that ends a hold chooses nothing. */
  let used = false;
  let stop = () => {};
  onCleanup(() => stop());

  const own = () => ownWindow()?.mode ?? null;
  const options = () =>
    LAYOUTS.filter((l) => own() === null || l.value === own()).map(({ value, label }) => ({
      value,
      label,
    }));
  const states = () => {
    const all: Partial<Record<Layout, { is: string; says: string }>> = {};
    for (const mode of MODES) {
      if (lifted() === mode) all[mode] = { is: "lifted", says: "" };
      else if (held() === mode) all[mode] = { is: "held", says: "" };
      else if (own() === null && isAway(mode)) {
        all[mode] = { is: "away", says: `${layoutOf(mode).label} is in its own window` };
      }
    }
    return all;
  };
  /** One of the modes is on its way back here from its own window. */
  const coming = () => {
    const what = over()?.what;
    return what?.kind === "mode" && own() === null;
  };

  const press = (e: PointerEvent & { currentTarget: HTMLElement }, mode: Layout) => {
    used = false;
    stop();
    if (e.button !== 0 || !(canLeave(mode) || own() === mode)) return;
    const button = e.currentTarget;
    const box = root.getBoundingClientRect();
    let last: PointerEvent = e;
    let going: Carry | null = null;
    const lift = () => {
      clearTimeout(timer);
      const picture = modePicture(layoutOf(mode).label, button.getBoundingClientRect());
      if (!picture) return;
      used = true;
      button.setPointerCapture?.(last.pointerId);
      going = carry({ kind: "mode", mode }, picture, last);
      setLifted(mode);
    };
    const timer = setTimeout(lift, HOLD);
    const move = (m: PointerEvent) => {
      last = m;
      if (going) going.move(m);
      else if (beside(box, m) > PULL) lift();
    };
    const end = () => {
      clearTimeout(timer);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", cancel);
      removeEventListener("keydown", key, true);
      setHeld(null);
      stop = () => {};
    };
    const cancel = () => {
      going?.cancel();
      setLifted(null);
      end();
    };
    const up = (u: PointerEvent) => {
      if (!going) return end();
      // Let go where it was, it stays there.
      if (beside(box, u) <= PULL) return cancel();
      void going.drop(u).finally(() => setLifted(null));
      end();
    };
    const key = (k: KeyboardEvent) => {
      if (k.key !== "Escape" || !going) return;
      k.preventDefault();
      k.stopPropagation();
      cancel();
    };
    setHeld(mode);
    stop = cancel;
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", cancel);
    addEventListener("keydown", key, true);
  };

  /** Passing over Build is no wish for it. Resting there, or coming to it with the keyboard, is. */
  let resting: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(resting));
  const near = (e: Event) => {
    clearTimeout(resting);
    const button = e.type !== "pointerleave" && (e.target as Element).closest("button, label");
    const isBuild = button && button.textContent?.trim() === layoutOf("build").label;
    if (isBuild) resting = setTimeout(getReady, 120);
  };

  const choose = (mode: Layout) => {
    if (used) {
      used = false;
      return;
    }
    if (!elsewhere(mode)) goToLayout(mode);
  };
  const menu = (e: MouseEvent, mode: Layout) => {
    const items = modeItems(mode);
    if (items.length) openMenu(e, layoutOf(mode).label, items);
  };

  return (
    <div
      ref={root}
      onPointerOver={near}
      onPointerLeave={near}
      onFocusIn={near}
      class="wn-switch"
      data-modes
      data-own={own() ? "" : undefined}
      data-coming={coming() ? "" : undefined}
      data-out={extraWindows().some((w) => w.mode) ? "" : undefined}
    >
      <Segmented
        look="float"
        label="Layout"
        value={own() ?? session.layout}
        options={options()}
        marks={waitingModes()}
        states={states()}
        onPress={press}
        onMenu={menu}
        onChange={choose}
      />
      <Show when={own()}>
        {(mode) => (
          <IconButton
            icon="popin"
            class="ui-float"
            label={`Bring ${layoutOf(mode()).label} back to the main window`}
            onClick={() => bringBack(mode())}
          />
        )}
      </Show>
    </div>
  );
}
