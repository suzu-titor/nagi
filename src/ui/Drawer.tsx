import {
  createComputed,
  createEffect,
  createSignal,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import type { HoleFor } from "../lib/commands/system";
import { duration } from "./motion";
import { cutPages } from "./overlay";

type Of = Extract<HoleFor, "sidebar" | "apps">;

interface Props {
  /** Whose opening in the pages it uses. */
  of: Of;
  side: "left" | "right";
  out: boolean;
  class: string;
  /** Without one it is as wide as what it holds. */
  width?: number;
  /** How far beyond the edge of its parent it comes out, towards the edge of the window. */
  shift?: number;
  children: JSX.Element;
}

/** One change of an opening after the other, so that an earlier one never has the last word. */
const sent: Partial<Record<Of, Promise<void>>> = {};
function cut(of: Of, hole: Parameters<typeof cutPages>[0]): Promise<void> {
  const next = (sent[of] ?? Promise.resolve()).then(() => cutPages(hole, of));
  sent[of] = next;
  return next;
}

/** Nobody has a finger on it when it leaves, so it sets off gently and is seen going. */
const leaves = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);

const frame = () =>
  new Promise<void>((done) => {
    // A hidden window draws no frames.
    const timer = setTimeout(done, 50);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      done();
    });
  });

/**
 * A panel that slides out of the window's edge over a page, and back. The page goes on: native
 * pages lie above the interface, so an opening in them follows the panel's edge. Turned around
 * halfway, it goes back from where it is.
 */
export function Drawer(props: Props) {
  const [here, setHere] = createSignal(false);
  /** Out from the start, it was out before it was made, and is not seen coming. */
  let there = untrack(() => props.out);
  createComputed(() => {
    if (props.out) setHere(true);
  });
  return (
    <Show when={here()}>
      <Panel
        {...props}
        there={there}
        onGone={() => {
          there = false;
          setHere(false);
        }}
      />
    </Show>
  );
}

function Panel(props: Props & { there: boolean; onGone: () => void }) {
  let room!: HTMLDivElement;
  let panel!: HTMLDivElement;
  /** How much of it is out, from none to 1. */
  let part = untrack(() => props.there) ? 1 : 0;
  let turn = 0;
  let still = false;

  const show = (now: number) => {
    part = now;
    const away = (props.side === "left" ? -1 : 1) * (1 - now) * 100;
    panel.style.translate = away ? `${away}% 0` : "";
  };
  const open = (now: number) => {
    const { left, right, top, width, height } = room.getBoundingClientRect();
    const seen = width * now;
    const hole = {
      x: props.side === "left" ? left : right - seen,
      y: top,
      width: seen,
      height,
      // The page is what has round corners there, see `ui.css` and `edges` in the core.
      radius: 0,
      scale: devicePixelRatio,
      flat: props.side,
    };
    return cut(props.of, seen >= 1 ? hole : null);
  };

  const slide = async (to: 0 | 1) => {
    const mine = ++turn;
    const over = () => mine !== turn;
    const ms = duration(to ? "--t-side" : "--t-side-out");
    still = false;
    if (part === to && to) {
      // On screen with the first picture of what holds it.
      await Promise.resolve();
      if (over()) return;
      still = true;
      return void open(1);
    }
    if (!ms) {
      show(to);
      if (!to) return props.onGone();
    }
    // What it holds is drawn for the first time, which is no time for a movement.
    await frame();
    const [from, start] = [part, performance.now()];
    while (!over()) {
      const t = ms ? Math.min(1, (performance.now() - start) / ms) : 1;
      const now = from + (to - from) * (to ? 1 - (1 - t) ** 4 : leaves(t));
      // The opening is never larger than what is there to be seen through it.
      if (to) {
        show(now);
        await frame();
        if (over()) return;
        await open(now);
      } else {
        await open(now);
        if (over()) return;
        show(now);
        await frame();
      }
      if (t < 1 || over()) continue;
      still = true;
      if (!to) props.onGone();
      return;
    }
  };

  createEffect(
    on(
      () => props.out,
      (out) => void slide(out ? 1 : 0),
    ),
  );
  const again = () => {
    if (still && props.out) void open(1);
  };
  createEffect(
    on([() => props.shift, () => props.side, () => props.width], again, { defer: true }),
  );
  onMount(() => {
    const sized = new ResizeObserver(again);
    sized.observe(room);
    onCleanup(() => sized.disconnect());
  });
  onCleanup(() => {
    turn += 1;
    void cut(props.of, null);
  });

  return (
    <div
      ref={room}
      class={`ui-drawer ${props.class}`}
      data-side={props.side}
      style={{
        width: props.width === undefined ? undefined : `${props.width}px`,
        "--shift": `${props.shift ?? 0}px`,
      }}
    >
      <div
        ref={(el) => {
          panel = el;
          show(part);
        }}
        class="ui-drawer-panel"
      >
        {props.children}
      </div>
    </div>
  );
}
