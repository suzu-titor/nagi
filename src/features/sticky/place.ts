/** Where the note lies in the window, and the opening for it in the pages. */
import { cutPages } from "../../ui/overlay";
import { remember, remembered } from "./open";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const START = { width: 300, height: 264 };
export const LEAST = { width: 224, height: 168 };
/** What it keeps from the edges of the window. */
const EDGE = 8;

type Size = { width: number; height: number };
const between = (low: number, value: number, high: number) =>
  Math.max(low, Math.min(value, Math.max(low, high)));

/** The box as it fits in the window now. What was chosen is kept for when there is room again. */
export function fitted(box: Box, view: Size): Box {
  const width = between(LEAST.width, box.width, view.width - 2 * EDGE);
  const height = between(LEAST.height, box.height, view.height - 2 * EDGE);
  return {
    width,
    height,
    x: Math.round(between(EDGE, box.x, view.width - width - EDGE)),
    y: Math.round(between(EDGE, box.y, view.height - height - EDGE)),
  };
}

/** Up at the right, clear of the bar and of the rail, until it is put somewhere. */
export const usualBox = (view: Size): Box => ({
  ...START,
  x: view.width - START.width - 72,
  y: 72,
});
export function savedBox(): Box | null {
  try {
    const box = JSON.parse(remembered("box") ?? "") as Box;
    if ([box.x, box.y, box.width, box.height].every(Number.isFinite)) return box;
  } catch {
    // Never moved, or not readable.
  }
  return null;
}
export const saveBox = (box: Box) => remember("box", JSON.stringify(box));

const frame = () =>
  new Promise<void>((done) => {
    // Without a picture being drawn, as in a hidden window, there are no frames.
    const timer = setTimeout(done, 50);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      done();
    });
  });

/**
 * Moves the opening in the pages and the note in it together: first the page makes room, then the
 * note goes there. Of several places asked for meanwhile only the last one counts.
 */
export function createFollower(
  show: (box: Box) => void,
  radius: () => number,
  of: "note" | "pick" = "note",
) {
  let next: Box | null = null;
  let busy = false;
  let gone = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    while (next && !gone) {
      const box = next;
      next = null;
      await cutPages({ ...box, radius: radius(), scale: devicePixelRatio }, of);
      if (gone) break;
      show(box);
      if (next) await frame();
    }
    busy = false;
  };
  return {
    to(box: Box) {
      gone = false;
      next = box;
      void run();
    },
    end() {
      gone = true;
      next = null;
      void cutPages(null, of);
    },
  };
}

/** Lays the paper down from its glued edge, or peels it off. Calls back with how much is down. */
export function unroll(
  from: number,
  to: number,
  ms: number,
  step: (part: number) => void,
): () => void {
  let stopped = false;
  void (async () => {
    const start = performance.now();
    for (;;) {
      const t = ms > 0 ? Math.min(1, (performance.now() - start) / ms) : 1;
      // Off at once, then a soft landing, as everything in Nagi moves.
      step(from + (to - from) * (1 - (1 - t) ** 3));
      if (t === 1) return;
      await frame();
      if (stopped) return;
    }
  })();
  return () => {
    stopped = true;
  };
}
