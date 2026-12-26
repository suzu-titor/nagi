/**
 * Where the lights are. Linked pages draw together, all push each other away, and those of
 * one notebook keep near each other. The same pages always come to rest in the same places.
 */
import { type Graph, sizeOf } from "./graph";

export type Places = Map<string, readonly [number, number]>;

export interface Layout {
  x: Float64Array;
  y: Float64Array;
  /** One step. Does nothing once everything is at rest. */
  tick(): void;
  settled(): boolean;
}

/** How far a light pushes, and how long a link wants to be. */
const REACH = 130;
const LINK = 64;
const PUSH = 20;
const REST = 0.012;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** `wide` is how much wider than high the pane is. `places` are from the last time. */
export function createLayout(graph: Graph, wide = 1.6, places: Places = new Map()): Layout {
  const { lights, ends, near, groups } = graph;
  const count = lights.length;
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const vx = new Float64Array(count);
  const vy = new Float64Array(count);
  const size = Float64Array.from(near, (n) => sizeOf(n.length));
  const stretch = Math.sqrt(Math.min(Math.max(wide, 0.5), 2.4));

  /* Each notebook starts as a round patch, and the patches lie around the middle. */
  const members = new Uint32Array(groups);
  for (const light of lights) members[light.group] = (members[light.group] as number) + 1;
  const homeX = new Float64Array(groups);
  const homeY = new Float64Array(groups);
  let before = 0;
  members.forEach((inside, g) => {
    const far = 34 * Math.sqrt(before + (g ? inside / 2 : 0));
    homeX[g] = far * Math.cos(g * GOLDEN) * stretch;
    homeY[g] = (far * Math.sin(g * GOLDEN)) / stretch;
    before += inside;
  });
  const seated = new Uint32Array(groups);
  const fresh: number[] = [];
  lights.forEach(({ id, group }, i) => {
    const old = places.get(id);
    const seat = seated[group] as number;
    seated[group] = seat + 1;
    if (!old) fresh.push(i);
    const far = 30 * Math.sqrt(seat + 0.5);
    x[i] = old ? old[0] : (homeX[group] as number) + far * Math.cos(seat * GOLDEN + group);
    y[i] = old ? old[1] : (homeY[group] as number) + far * Math.sin(seat * GOLDEN + group);
  });
  // A new page appears beside what it is linked with.
  if (fresh.length < count) {
    for (const i of fresh) {
      const known = near[i]?.find((n) => places.has(lights[n]?.id ?? ""));
      if (known === undefined) continue;
      x[i] = (x[known] as number) + 30 * Math.cos(i);
      y[i] = (y[known] as number) + 30 * Math.sin(i);
    }
  }

  /** How much may still move. A few new lights stir the others only a little. */
  let heat = !count || (places.size > 0 && !fresh.length) ? 0 : places.size ? 0.3 : 1;
  const cooling = 1 - REST ** (1 / (count > 2000 ? 110 : 220));

  const push = (a: number, b: number) => {
    let dx = (x[b] as number) - (x[a] as number);
    let dy = (y[b] as number) - (y[a] as number);
    let d = dx * dx + dy * dy;
    if (d >= REACH * REACH) return;
    if (d < 0.01) {
      // On the same spot they have no direction, so each pair gets one of its own.
      dx = Math.cos(a + b * GOLDEN) * 0.1;
      dy = Math.sin(a + b * GOLDEN) * 0.1;
      d = 0.01;
    }
    d = Math.sqrt(d);
    const free = 1 - d / REACH;
    const gap = (size[a] as number) + (size[b] as number) + 12 - d;
    const by = ((PUSH * free * free + (gap > 0 ? gap * 0.6 : 0)) * heat) / d;
    vx[a] = (vx[a] as number) - dx * by;
    vy[a] = (vy[a] as number) - dy * by;
    vx[b] = (vx[b] as number) + dx * by;
    vy[b] = (vy[b] as number) + dy * by;
  };

  /** Only lights in the same or the next square can reach each other. */
  const order = new Uint32Array(count);
  const square = new Uint32Array(count);
  const pushAll = () => {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (let i = 0; i < count; i++) {
      left = Math.min(left, x[i] as number);
      right = Math.max(right, x[i] as number);
      top = Math.min(top, y[i] as number);
      bottom = Math.max(bottom, y[i] as number);
    }
    const columns = Math.floor((right - left) / REACH) + 1;
    const rows = Math.floor((bottom - top) / REACH) + 1;
    const start = new Uint32Array(columns * rows + 1);
    for (let i = 0; i < count; i++) {
      const at =
        Math.floor(((x[i] as number) - left) / REACH) +
        columns * Math.floor(((y[i] as number) - top) / REACH);
      square[i] = at;
      start[at] = (start[at] as number) + 1;
    }
    for (let c = 1; c <= columns * rows; c++) {
      start[c] = (start[c] as number) + (start[c - 1] as number);
    }
    for (let i = count - 1; i >= 0; i--) {
      const at = square[i] as number;
      start[at] = (start[at] as number) - 1;
      order[start[at] as number] = i;
    }
    const meet = (from: number, to: number) => {
      for (let i = start[from] as number; i < (start[from + 1] as number); i++) {
        const first = from === to ? i + 1 : (start[to] as number);
        for (let j = first; j < (start[to + 1] as number); j++) {
          push(order[i] as number, order[j] as number);
        }
      }
    };
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const here = row * columns + column;
        if (start[here] === start[here + 1]) continue;
        meet(here, here);
        const last = column === columns - 1;
        if (!last) meet(here, here + 1);
        if (row === rows - 1) continue;
        if (column) meet(here, here + columns - 1);
        meet(here, here + columns);
        if (!last) meet(here, here + columns + 1);
      }
    }
  };

  const pull = () => {
    for (let l = 0; l < ends.length; l += 2) {
      const a = ends[l] as number;
      const b = ends[l + 1] as number;
      const dx = (x[b] as number) + (vx[b] as number) - (x[a] as number) - (vx[a] as number);
      const dy = (y[b] as number) + (vy[b] as number) - (y[a] as number) - (vy[a] as number);
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const [na, nb] = [near[a]?.length ?? 1, near[b]?.length ?? 1];
      const by = (((d - LINK) / d) * heat * 0.8) / Math.min(na, nb);
      // The one with more links is the heavier one.
      const share = na / (na + nb);
      vx[b] = (vx[b] as number) - dx * by * share;
      vy[b] = (vy[b] as number) - dy * by * share;
      vx[a] = (vx[a] as number) + dx * by * (1 - share);
      vy[a] = (vy[a] as number) + dy * by * (1 - share);
    }
  };

  /** Many lights would press the ones in the middle together, so they are held less. */
  const loose = (many: number) => Math.min(1, 300 / many);
  const middle = 0.012 * loose(count);
  const gather = () => {
    homeX.fill(0);
    homeY.fill(0);
    lights.forEach(({ group }, i) => {
      homeX[group] = (homeX[group] as number) + (x[i] as number) / (members[group] as number);
      homeY[group] = (homeY[group] as number) + (y[i] as number) / (members[group] as number);
    });
    lights.forEach(({ group }, i) => {
      const [px, py] = [x[i] as number, y[i] as number];
      const near = 0.035 * loose(members[group] as number);
      const pullX = ((homeX[group] as number) - px) * near - (px * middle) / stretch;
      const pullY = ((homeY[group] as number) - py) * near - py * middle * stretch;
      vx[i] = (vx[i] as number) + pullX * heat;
      vy[i] = (vy[i] as number) + pullY * heat;
    });
  };

  return {
    x,
    y,
    settled: () => heat === 0,
    tick() {
      if (!heat) return;
      pushAll();
      pull();
      gather();
      for (let i = 0; i < count; i++) {
        vx[i] = (vx[i] as number) * 0.6;
        vy[i] = (vy[i] as number) * 0.6;
        x[i] = (x[i] as number) + (vx[i] as number);
        y[i] = (y[i] as number) + (vy[i] as number);
      }
      heat -= heat * cooling;
      if (heat < REST) heat = 0;
    },
  };
}
