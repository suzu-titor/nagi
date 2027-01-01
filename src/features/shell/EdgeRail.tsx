import { createEffect, createSignal, type JSX, on, onCleanup, onMount } from "solid-js";
import { overlays } from "../../lib/app-state";
import type { Side } from "../../lib/prefs/frame";
import { Drawer, modalOpen } from "../../ui";
import { panel, railOut } from "../apps";
import { leftMeanwhile, OPEN_AFTER_RAIL, pointerIn, watchRim } from "./rim";
import { peek, setPeek } from "./view";

const OPEN_AFTER = 80;
const CLOSE_AFTER = 320;

/**
 * The compact sidebar: a sliver at the window's edge that brings it out over the page, which goes
 * on. It also comes out for the sidebar button, and for Ctrl+B while a page does not have the
 * keyboard. It leaves on Escape or a press elsewhere.
 */
export function EdgeRail(props: { side: Side; width: number; children: JSX.Element }) {
  let root!: HTMLDivElement;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let came: HTMLElement | null = null;
  /** Whether the pointer is in the sidebar or its sliver. */
  let inside = false;
  const cancel = () => clearTimeout(timer);
  const box = () => root.querySelector(".ui-drawer")?.getBoundingClientRect();
  /** Something of the sidebar's own is open, such as a menu or a dialog. */
  const busy = () => overlays() > 0;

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
  const enter = (after: number) => {
    cancel();
    if (!peek()) timer = setTimeout(() => setPeek("pointer"), after);
  };
  const leave = () => {
    if (peek() === "keys") return;
    if (peek()) leaving();
    else cancel();
  };

  /** It comes out beside the rail of apps, over the app that is open between the two. */
  const [shift, setShift] = createSignal(0);
  const measure = () => {
    const { left, right } = root.getBoundingClientRect();
    const rail = document
      .querySelector(`:is(.ap-out, .sh-frame > .ap-rail)[data-side="${props.side}"]`)
      ?.getBoundingClientRect();
    setShift(
      props.side === "left" ? left - (rail?.right ?? 0) : (rail?.left ?? innerWidth) - right,
    );
  };
  createEffect(
    on([peek, railOut, panel, () => props.side], ([out]) => {
      if (out) measure();
    }),
  );
  createEffect(() => {
    if (peek() !== "keys") return;
    queueMicrotask(() =>
      root
        .querySelector<HTMLElement>(".sh-peek button:not(:disabled)")
        ?.focus({ preventScroll: true }),
    );
  });

  watchRim({
    side: () => props.side,
    enter: () => enter(OPEN_AFTER_RAIL),
    leave: () => !inside && leave(),
  });

  createEffect(() => {
    if (!peek()) return;
    if (!root.contains(document.activeElement)) came = document.activeElement as HTMLElement;
    const outside = (e: PointerEvent) => {
      const at = e.target as Element;
      // The sidebar button answers for itself.
      if (!busy() && !root.contains(at) && !at.closest('[aria-controls="nagi-rail"]')) close();
    };
    let here = true;
    // A press on a page is not heard here, only that the page has the keyboard then. It also gets
    // that by itself, when the mode changes under the pointer, and nobody pressed anything then.
    const away = async () => {
      if (busy()) return;
      if (peek() === "pointer" && (await pointerIn(box))) return;
      if (here && !busy()) close();
    };
    document.addEventListener("pointerdown", outside, true);
    addEventListener("blur", away);
    onCleanup(() => {
      here = false;
      document.removeEventListener("pointerdown", outside, true);
      removeEventListener("blur", away);
    });
  });
  onMount(() => {
    // It was out in the mode before, and the pointer may have left since.
    if (peek()) {
      const gone = () => {
        // What was heard here can be from before the other mode, and this is where it is now.
        inside = false;
        leave();
      };
      onCleanup(leftMeanwhile(box, gone));
    }
    addEventListener("resize", measure);
    onCleanup(() => removeEventListener("resize", measure));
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
      onPointerEnter={() => {
        inside = true;
        enter(OPEN_AFTER);
      }}
      onPointerLeave={() => {
        inside = false;
        leave();
      }}
      onKeyDown={(e) => {
        // A menu hears Escape itself, and one that is on its way out holds nothing up.
        if (e.key !== "Escape" || e.defaultPrevented || modalOpen() || !peek()) return;
        e.preventDefault();
        close();
      }}
    >
      <Drawer
        of="sidebar"
        side={props.side}
        out={peek() !== null}
        class="sh-peek"
        width={props.width}
        shift={shift()}
      >
        {props.children}
      </Drawer>
    </div>
  );
}
