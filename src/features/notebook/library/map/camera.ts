/** What part of the map is in view. A place on the pane is `world * k + x`. */

export interface Camera {
  k: number;
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const NEAREST = 4;
/** A few pages are not blown up to fill the pane. */
const ROOMY = 1.9;

export function boundsOf(x: ArrayLike<number>, y: ArrayLike<number>): Bounds {
  const b = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (let i = 0; i < x.length; i++) {
    b.left = Math.min(b.left, x[i] as number);
    b.right = Math.max(b.right, x[i] as number);
    b.top = Math.min(b.top, y[i] as number);
    b.bottom = Math.max(b.bottom, y[i] as number);
  }
  return x.length ? b : { left: 0, top: 0, right: 0, bottom: 0 };
}

/** What stays free around the lights. Names mostly stand to the right of theirs. */
const edges = (width: number) => ({
  left: Math.min(48, width * 0.08),
  right: Math.min(150, width * 0.24),
  top: 36,
  bottom: 52,
});

/** Everything in view. */
export function allOf(bounds: Bounds, { width, height }: Size): Camera {
  const { left, right, top, bottom } = edges(width);
  const wide = Math.max(width - left - right, 40);
  const high = Math.max(height - top - bottom, 40);
  const k = Math.min(
    wide / Math.max(bounds.right - bounds.left, 1),
    high / Math.max(bounds.bottom - bounds.top, 1),
    ROOMY,
  );
  return {
    k,
    x: left + wide / 2 - (k * (bounds.left + bounds.right)) / 2,
    y: top + high / 2 - (k * (bounds.top + bounds.bottom)) / 2,
  };
}

/** Closer or farther, while the place under the pointer stays where it is. */
export function zoomed(
  camera: Camera,
  by: number,
  at: { x: number; y: number },
  widest: number,
): Camera {
  const k = Math.min(Math.max(camera.k * by, widest * 0.6), Math.max(NEAREST, widest));
  const part = k / camera.k;
  return { k, x: at.x - (at.x - camera.x) * part, y: at.y - (at.y - camera.y) * part };
}

/** Never so far away that nothing of the map is left on the pane. */
export function held(camera: Camera, bounds: Bounds, { width, height }: Size): Camera {
  const keep = (at: number, from: number, to: number, size: number) =>
    Math.min(Math.max(at, size * 0.25 - to * camera.k), size * 0.75 - from * camera.k);
  return {
    k: camera.k,
    x: keep(camera.x, bounds.left, bounds.right, width),
    y: keep(camera.y, bounds.top, bounds.bottom, height),
  };
}

/** Moves only as far as is needed to see a place. */
export function reveal(
  camera: Camera,
  at: { x: number; y: number },
  { width, height }: Size,
): Camera {
  const [px, py] = [at.x * camera.k + camera.x, at.y * camera.k + camera.y];
  const { left, right, top, bottom } = edges(width);
  return {
    k: camera.k,
    x: camera.x + Math.max(Math.min(px, width - right), left) - px,
    y: camera.y + Math.max(Math.min(py, height - bottom), top) - py,
  };
}

/** Part of the way from one view to another. What is under the pointer stays there. */
export const between = (a: Camera, b: Camera, part: number): Camera => ({
  k: a.k + (b.k - a.k) * part,
  x: a.x + (b.x - a.x) * part,
  y: a.y + (b.y - a.y) * part,
});

/** The light nearest to the pointer, if it is on one or just beside it. */
export function lightAt(
  at: { x: number; y: number },
  camera: Camera,
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  radius: (i: number) => number,
): number | null {
  let best: number | null = null;
  let least = Infinity;
  for (let i = 0; i < x.length; i++) {
    const far =
      Math.hypot(
        (x[i] as number) * camera.k + camera.x - at.x,
        (y[i] as number) * camera.k + camera.y - at.y,
      ) - radius(i);
    if (far < 7 && far < least) {
      least = far;
      best = i;
    }
  }
  return best;
}
