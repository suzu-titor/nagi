/** Which names have room on the pane. */

const CELL = 6;

/** The pane in small squares. A square belongs to the first who takes it. */
export function createRoom(width: number, height: number) {
  const columns = Math.ceil(width / CELL);
  const rows = Math.ceil(height / CELL);
  const taken = new Uint8Array(columns * rows);
  const squares = (x: number, y: number, w: number, h: number) => ({
    left: Math.max(Math.floor(x / CELL), 0),
    right: Math.min(Math.floor((x + w) / CELL), columns - 1),
    top: Math.max(Math.floor(y / CELL), 0),
    bottom: Math.min(Math.floor((y + h) / CELL), rows - 1),
  });
  const fill = (x: number, y: number, w: number, h: number) => {
    const s = squares(x, y, w, h);
    for (let row = s.top; row <= s.bottom; row++) {
      for (let column = s.left; column <= s.right; column++) taken[row * columns + column] = 1;
    }
  };
  return {
    fill,
    /** Takes the place when all of it is free and on the pane. */
    take(x: number, y: number, w: number, h: number): boolean {
      if (x < 0 || y < 0 || x + w > width || y + h > height) return false;
      const s = squares(x, y, w, h);
      for (let row = s.top; row <= s.bottom; row++) {
        for (let column = s.left; column <= s.right; column++) {
          if (taken[row * columns + column]) return false;
        }
      }
      fill(x, y, w, h);
      return true;
    },
  };
}

export interface Named {
  /** The light, in the middle of it. */
  x: number;
  y: number;
  radius: number;
  /** How wide its name is. */
  width: number;
}

/** A light with its name, which stands to the right of it, or to the left when only there is room. */
export interface Shown {
  i: number;
  left: boolean;
}

export const NAME_HEIGHT = 18;
export const NAME_GAP = 6;
/** Names beyond this many are noise. */
const MOST = 70;

/**
 * The lights whose names are shown. They come in order of importance. The `first` of them are
 * named even over a smaller light, the others only where nothing is in the way.
 */
export function namesWithRoom(
  lights: readonly number[],
  look: (i: number) => Named,
  { width, height }: { width: number; height: number },
  first = 0,
): Shown[] {
  const room = createRoom(width, height);
  const inView: { i: number; at: Named }[] = [];
  for (const i of lights) {
    const at = look(i);
    if (at.x >= 0 && at.y >= 0 && at.x <= width && at.y <= height) inView.push({ i, at });
  }
  const named: Shown[] = [];
  const done = new Set<number>();
  /** Right of the light wherever that is possible, so that most names read the same way. */
  const name = (some: typeof inView) => {
    for (const left of [false, true]) {
      for (const { i, at } of some) {
        if (named.length >= MOST) return;
        const out = at.radius + NAME_GAP;
        const x = left ? at.x - out - at.width : at.x + out;
        if (done.has(i) || !room.take(x, at.y - NAME_HEIGHT / 2, at.width, NAME_HEIGHT)) continue;
        done.add(i);
        named.push({ i, left });
      }
    }
  };
  const eager = new Set(lights.slice(0, first));
  const important = inView.filter((one) => eager.has(one.i));
  for (const { at } of important) {
    room.fill(at.x - at.radius, at.y - at.radius, at.radius * 2, at.radius * 2);
  }
  name(important);
  for (const { at } of inView) {
    room.fill(at.x - at.radius, at.y - at.radius, at.radius * 2, at.radius * 2);
  }
  name(inView.filter((one) => !eager.has(one.i)));
  return named;
}
