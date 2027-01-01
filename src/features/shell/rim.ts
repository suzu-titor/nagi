import { onCleanup } from "solid-js";
import { call } from "../../lib/ipc";
import type { Side } from "../../lib/prefs/frame";

/** This close to the end of the window it no longer matters what lies there. */
const END = 4;
/** Over the rail of apps the pointer may only be passing. */
export const OPEN_AFTER_RAIL = 140;

/**
 * The rail of apps can stand at the window's edge, where the sidebar that hides itself is looked
 * for. Its empty part and the last pixels before the end are that edge then: an app under the
 * pointer is still only that app.
 */
export function watchRim(on: { side: () => Side; enter: () => void; leave: () => void }): void {
  let near = false;
  const go = (now: boolean) => {
    if (now === near) return;
    near = now;
    if (now) on.enter();
    else on.leave();
  };
  const move = (e: PointerEvent) => {
    const at = e.target as Element | null;
    const rail = at?.closest?.<HTMLElement>(".ap-rail");
    // With a button down, something is being dragged along it.
    if (!rail || rail.dataset.side !== on.side() || e.buttons) return go(false);
    const { left, right } = rail.getBoundingClientRect();
    const end = on.side() === "left" ? e.clientX < left + END : e.clientX >= right - END;
    go(end || !at?.closest("button"));
  };
  const gone = () => go(false);
  document.addEventListener("pointermove", move);
  document.documentElement.addEventListener("pointerleave", gone);
  onCleanup(() => {
    document.removeEventListener("pointermove", move);
    document.documentElement.removeEventListener("pointerleave", gone);
  });
}

/** As long as it takes until the pointer is heard where the sidebar now is. */
const ARRIVED = 200;

/** Whether Windows has the pointer in this place. Null when that can't be told. */
export async function pointerIn(box: () => DOMRect | undefined): Promise<boolean | null> {
  const at = await call("frame_pointer").catch(() => null);
  const here = box();
  if (!at || !here) return null;
  const [x, y] = [at[0] / devicePixelRatio, at[1] / devicePixelRatio];
  return x >= here.left && x <= here.right && y >= here.top && y <= here.bottom;
}

/**
 * A sidebar that stayed out while the mode changed under the pointer hears nothing of it if the
 * pointer left in that moment. Asks once where it is, and says so if that is elsewhere.
 */
export function leftMeanwhile(box: () => DOMRect | undefined, gone: () => void): () => void {
  const timer = setTimeout(async () => {
    if ((await pointerIn(box)) === false) gone();
  }, ARRIVED);
  return () => clearTimeout(timer);
}
