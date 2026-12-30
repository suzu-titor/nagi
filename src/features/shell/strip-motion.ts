/**
 * How the modes at the top of the sidebar move when another one opens, or when they are ordered
 * anew: the colour of the open one glides over, the marks slide to where they stand now, and the
 * new name comes in. The layout is there at once, so a press halfway lands on what it was meant
 * for, and the movement goes on from wherever things had got to.
 */
import { createComputed, createEffect, on } from "solid-js";
import { type GlideStart, glide, play, reducedMotion } from "../../ui";

const OPEN = ".mo-mark[aria-current]";

/** `key` changes with the open mode and the order, and not with the width of the strip. */
export function useStripMotion(root: () => HTMLElement | undefined, key: () => string): void {
  let places = new Map<Element, number>();
  let start: GlideStart | undefined;
  let before: Element | null = null;
  /** Begun here, and taken away before the marks are measured where they belong. */
  const begun: Animation[] = [];

  const marks = () => [...(root()?.querySelectorAll<HTMLElement>(".mo-mark") ?? [])];
  const pictureOf = (mark: Element) => mark.querySelector(".ui-icon") ?? mark;
  const move = (el: Element, frames: Keyframe[], time = "--t-tab", delay = 0) => {
    const movement = play(el, frames, time, {
      delay: reducedMotion() ? 0 : delay,
      fill: "backwards",
    });
    if (movement) begun.push(movement);
  };

  // While the marks still stand where they are seen.
  createComputed(
    on(
      key,
      () => {
        places = new Map(marks().map((m) => [m, pictureOf(m).getBoundingClientRect().left]));
        before = root()?.querySelector(OPEN) ?? null;
        const colour = root()?.querySelector(".ui-glide") ?? before;
        start = colour
          ? {
              box: colour.getBoundingClientRect(),
              background: getComputedStyle(colour).backgroundColor,
            }
          : undefined;
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      key,
      () => {
        for (const movement of begun.splice(0)) movement.cancel();
        // The first modes are just there, and a strip that is out of sight has no width.
        if (!places.size || !root()?.clientWidth) return;
        const open = root()?.querySelector<HTMLElement>(OPEN);
        if (open && start) glide(open, open, start);
        /** How far the picture of the open one still comes from, over where its name goes. */
        let over = 0;
        for (const mark of marks()) {
          const old = places.get(mark);
          const picture = pictureOf(mark);
          if (old === undefined) {
            move(mark === open ? picture : mark, [{ opacity: 0 }, { opacity: 1 }]);
            continue;
          }
          const far = old - picture.getBoundingClientRect().left;
          if (mark === open) over = far;
          // The colour behind the open one moves by itself, so there only the picture does.
          if (Math.abs(far) > 0.5 && !reducedMotion()) {
            const from = { translate: `${far}px 0` };
            move(mark === open ? picture : mark, [from, { translate: "0 0" }]);
          }
        }
        if (!open || open === before) return;
        const name = open.querySelector(".mo-name");
        const arrow = open.querySelector(".mo-name + .ui-icon");
        const side = (start?.box.left ?? 0) > open.getBoundingClientRect().left ? 4 : -4;
        const seen = { opacity: 1, translate: "0 0" };
        // The name waits until the picture has passed.
        const wait = over > 8 ? 80 : 40;
        if (name) move(name, [{ opacity: 0, translate: `${side}px 0` }, seen], "--t-hover", wait);
        if (arrow)
          move(
            arrow,
            [
              { opacity: 0, scale: "0.8" },
              { opacity: 1, scale: "1" },
            ],
            "--t-hover",
            wait + 20,
          );
      },
      { defer: true },
    ),
  );
}
