/** Draws the map on a canvas, and moves only while something on it moves. */
import { duration, reducedMotion } from "../../../../ui/motion";
import { shortTitle } from "../../cite";
import {
  allOf,
  between,
  boundsOf,
  type Camera,
  held,
  lightAt,
  reveal,
  type Size,
  zoomed,
} from "./camera";
import { type Graph, sizeOf } from "./graph";
import type { Layout } from "./layout";
import { NAME_GAP, namesWithRoom } from "./names";
import { GLOW, type Lamp, type Paint, readPaint } from "./paint";

/** How long one picture may spend on moving the lights. */
const BUDGET = 10;
/** At most this many steps for one picture, so that a small map also drifts into place. */
const STEPS = 6;
const FAINT = 0.22;
const HUBS = 12;

interface Hooks {
  /** The pointer is on a light, or on none. */
  onPoint: (at: number | null) => void;
  onOpen: (at: number) => void;
}

export function createScene(canvas: HTMLCanvasElement, hooks: Hooks) {
  const on = canvas.getContext("2d");
  let paint: Paint | undefined;
  let graph: Graph = { lights: [], ends: new Uint32Array(), near: [], groups: 0 };
  let layout: Layout | undefined;
  let byLinks: number[] = [];
  /** How many of them many others are linked with. */
  let hubs = 0;
  let widths = new Float32Array();
  let size: Size = { width: 0, height: 0 };
  let camera: Camera = { k: 1, x: 0, y: 0 };
  let wanted = camera;
  /** The person moved the map, so it no longer follows its own size. */
  let moved = false;
  let lit: number | null = null;
  /** Keeps its lines for as long as they fade. */
  let last = -1;
  let ring = false;
  /** 0 when all lights are equal, 1 when only the chosen one and its neighbours are bright. */
  let dim = 0;
  let levels = new Float32Array();
  let nameLevels = new Float32Array();
  /** Lights whose name is on their left. */
  let lefts = new Set<number>();
  let named = new Set<number>();
  let namesFor = "";
  let frame = 0;
  let before = 0;

  const count = () => graph.lights.length;
  /** Lights grow more slowly than the distances between them. */
  const scale = () => Math.min(Math.max(Math.sqrt(camera.k), 0.36), 1.5);
  const radius = (i: number) => sizeOf(graph.near[i]?.length ?? 0) * scale();
  const placeOf = (i: number) => ({
    x: (layout?.x[i] ?? 0) * camera.k + camera.x,
    y: (layout?.y[i] ?? 0) * camera.k + camera.y,
  });
  const bounds = () => boundsOf(layout?.x ?? [], layout?.y ?? []);

  const wake = () => {
    if (!frame && on) frame = requestAnimationFrame(draw);
  };

  const widthOf = (i: number) => {
    if (!widths[i] && on) {
      on.font = paint?.font ?? "";
      widths[i] = on.measureText(shortTitle(graph.lights[i]?.title ?? "")).width + 4;
    }
    return widths[i] as number;
  };

  const chooseNames = () => {
    const key = [camera.k, camera.x, camera.y, size.width, size.height, lit].join();
    if (key === namesFor) return;
    namesFor = key;
    const near = lit === null ? [] : [lit, ...(graph.near[lit] ?? [])];
    const look = (i: number) => ({ ...placeOf(i), radius: radius(i), width: widthOf(i) });
    const shown = namesWithRoom(lit === null ? byLinks : near, look, size, near.length ? 1 : hubs);
    named = new Set(shown.map((s) => s.i));
    // A name on its way out stays on the side it was on.
    for (const { i, left } of shown) {
      if (left) lefts.add(i);
      else lefts.delete(i);
    }
  };

  /** Moves everything a little nearer to where it should be. True when nothing is left to do. */
  const step = (part: number): boolean => {
    let still = true;
    const ease = (from: number, to: number) => {
      const next = from + (to - from) * part;
      if (Math.abs(to - next) < 0.01) return to;
      still = false;
      return next;
    };
    const around = lit === null ? null : new Set([lit, ...(graph.near[lit] ?? [])]);
    dim = ease(dim, around ? 1 : 0);
    if (dim === 0) last = -1;
    for (let i = 0; i < count(); i++) {
      levels[i] = ease(levels[i] as number, !around || around.has(i) ? 1 : FAINT);
    }
    const next = between(camera, wanted, part);
    const far =
      Math.abs(wanted.x - next.x) + Math.abs(wanted.y - next.y) + Math.abs(wanted.k / next.k - 1);
    camera = far < 0.3 ? wanted : next;
    if (camera !== wanted) still = false;
    if (layout?.settled()) {
      chooseNames();
      for (let i = 0; i < count(); i++) {
        nameLevels[i] = ease(nameLevels[i] as number, named.has(i) ? 1 : 0);
      }
    } else still = false;
    return still;
  };

  /** Lets the lights drift for a moment, with all of them in view. */
  const settle = () => {
    if (!layout || layout.settled()) return;
    const calm = reducedMotion();
    const start = performance.now();
    for (let n = 0; (calm || n < STEPS) && !layout.settled(); n++) {
      layout.tick();
      if (performance.now() - start > BUDGET) break;
    }
    if (!moved) {
      wanted = allOf(bounds(), size);
      camera = wanted;
    }
  };

  const drawLinks = (g: CanvasRenderingContext2D, p: Paint, only: number | null) => {
    const { x, y } = layout as Layout;
    const { ends } = graph;
    g.beginPath();
    for (let l = 0; l < ends.length; l += 2) {
      const a = ends[l] as number;
      const b = ends[l + 1] as number;
      if (only !== null && a !== only && b !== only) continue;
      g.moveTo((x[a] as number) * camera.k + camera.x, (y[a] as number) * camera.k + camera.y);
      g.lineTo((x[b] as number) * camera.k + camera.x, (y[b] as number) * camera.k + camera.y);
    }
    g.strokeStyle = p.ink;
    g.stroke();
  };

  const drawLights = (g: CanvasRenderingContext2D, p: Paint) => {
    const seen: number[] = [];
    for (let i = 0; i < count(); i++) {
      const at = placeOf(i);
      const out = 6 * radius(i);
      if (at.x < -out || at.x > size.width + out || at.y < -3 * out || at.y > size.height + out) {
        continue;
      }
      seen.push(i);
    }
    for (const i of seen) {
      const { glow } = p.lamps[graph.lights[i]?.color ?? "slate"];
      const r = radius(i);
      // Smaller than this it is only a haze.
      if (!glow || r < 2) continue;
      const at = placeOf(i);
      // Many small ones together would make a fog.
      g.globalAlpha = (levels[i] as number) * Math.min(r / 7, 1);
      const { width, height, at: middle } = GLOW;
      g.drawImage(glow, at.x - middle * r, at.y - middle * r, width * r, height * r);
    }
    // Those that look the same are one shape, which is much faster than thousands.
    const dark = new Path2D();
    const alike = new Map<string, { level: number; lamp: Lamp; edged: boolean; shape: Path2D }>();
    for (const i of seen) {
      const color = graph.lights[i]?.color ?? "slate";
      const at = placeOf(i);
      const r = radius(i);
      const level = Math.round((levels[i] as number) * 50) / 50;
      const edged = r >= 2.5;
      const key = `${color} ${level} ${edged}`;
      let one = alike.get(key);
      if (!one) {
        one = { level, lamp: p.lamps[color], edged, shape: new Path2D() };
        alike.set(key, one);
      }
      for (const shape of level < 1 ? [one.shape, dark] : [one.shape]) {
        shape.moveTo(at.x + r, at.y);
        shape.arc(at.x, at.y, r, 0, Math.PI * 2);
      }
    }
    // No line shines through a light that went dark.
    g.globalAlpha = 1;
    g.globalCompositeOperation = "destination-out";
    g.fill(dark);
    g.globalCompositeOperation = "source-over";
    g.lineWidth = 1;
    for (const { level, lamp, edged, shape } of alike.values()) {
      g.globalAlpha = level;
      g.fillStyle = lamp.core;
      g.fill(shape);
      if (!edged) continue;
      g.strokeStyle = lamp.rim;
      g.stroke(shape);
    }
  };

  const drawNames = (g: CanvasRenderingContext2D, p: Paint) => {
    g.font = p.font;
    g.textBaseline = "middle";
    g.lineJoin = "round";
    g.lineWidth = 4;
    for (let i = 0; i < count(); i++) {
      const level = nameLevels[i] as number;
      if (level < 0.02) continue;
      const at = placeOf(i);
      const out = radius(i) + NAME_GAP;
      const x = lefts.has(i) ? at.x - out - (widths[i] as number) + 4 : at.x + out;
      const words = shortTitle(graph.lights[i]?.title ?? "");
      g.globalAlpha = level;
      // Lines end before a name, whatever is behind the map.
      g.globalCompositeOperation = "destination-out";
      g.strokeText(words, x, at.y + 0.5);
      g.globalCompositeOperation = "source-over";
      g.fillStyle = i === lit ? p.ink : p.quiet;
      g.fillText(words, x, at.y + 0.5);
    }
  };

  const paintAll = () => {
    if (!on || !layout || !size.width) return;
    paint ??= readPaint();
    const g = on;
    const ratio = canvas.width / size.width;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, size.width, size.height);
    g.lineWidth = 1;
    g.globalAlpha = (paint.dark ? 0.2 : 0.17) * (1 - dim * 0.72);
    drawLinks(g, paint, null);
    if (last >= 0) {
      g.lineWidth = 1.25;
      g.globalAlpha = 0.6 * dim;
      drawLinks(g, paint, last);
    }
    drawLights(g, paint);
    drawNames(g, paint);
    if (ring && lit !== null) {
      const at = placeOf(lit);
      g.globalAlpha = 1;
      g.lineWidth = 2;
      g.strokeStyle = paint.focus;
      g.beginPath();
      g.arc(at.x, at.y, radius(lit) + 4, 0, Math.PI * 2);
      g.stroke();
    }
    g.globalAlpha = 1;
  };

  function draw(now: number) {
    frame = 0;
    const since = before ? Math.min(now - before, 50) : 16;
    settle();
    // Nothing is shown of the way when movement is turned off, only where it ends.
    const calm = reducedMotion();
    const still = step(calm ? 1 : 1 - Math.exp((-since * 4) / (duration("--t-tab") || 200)));
    if (!calm || layout?.settled()) paintAll();
    before = still ? 0 : now;
    if (!still) wake();
  }

  /* The pointer --------------------------------------------------------- */

  let press: { x: number; y: number; from: Camera; drags: boolean } | null = null;
  const spot = (event: PointerEvent | WheelEvent) => {
    const box = canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const under = (event: PointerEvent) =>
    layout ? lightAt(spot(event), camera, layout.x, layout.y, radius) : null;
  const point = (at: number | null) => {
    canvas.style.cursor = at === null ? "" : "pointer";
    hooks.onPoint(at);
  };

  const events: { [K in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[K]) => void } = {
    pointerdown: (event) => {
      if (event.button !== 0 || press) return;
      canvas.setPointerCapture(event.pointerId);
      press = { ...spot(event), from: camera, drags: false };
      wanted = camera;
    },
    pointermove: (event) => {
      if (!press) {
        if (event.pointerType !== "touch") point(under(event));
        return;
      }
      const at = spot(event);
      const [dx, dy] = [at.x - press.x, at.y - press.y];
      if (!press.drags && Math.hypot(dx, dy) < 4) return;
      if (!press.drags) {
        point(null);
        canvas.style.cursor = "grabbing";
      }
      press.drags = true;
      moved = true;
      const { k, x, y } = press.from;
      // It stays under the hand, so nothing eases here.
      wanted = held({ k, x: x + dx, y: y + dy }, bounds(), size);
      camera = wanted;
      wake();
    },
    pointerup: (event) => {
      const dragged = press?.drags;
      if (!press) return;
      press = null;
      canvas.style.cursor = "";
      const at = under(event);
      if (!dragged && at !== null) hooks.onOpen(at);
      else if (event.pointerType !== "touch") point(at);
    },
    pointercancel: () => {
      press = null;
      point(null);
    },
    pointerleave: () => {
      if (!press) point(null);
    },
    wheel: (event) => {
      event.preventDefault();
      const lines = event.deltaMode === 1 ? 33 : 1;
      // A pinch on a touchpad arrives as a small turn with Ctrl.
      const turn = Math.min(Math.max(event.deltaY * lines, -240), 240);
      zoom(Math.exp(-turn * (event.ctrlKey ? 0.01 : 0.0022)), spot(event));
    },
  };
  for (const [name, does] of Object.entries(events)) {
    canvas.addEventListener(name, does as EventListener, { passive: false });
  }

  const zoom = (by: number, at = { x: size.width / 2, y: size.height / 2 }) => {
    if (!layout || press) return;
    moved = true;
    const whole = allOf(bounds(), size).k;
    wanted = held(zoomed(wanted, by, at, whole), bounds(), size);
    wake();
  };

  return {
    /** Shows these pages. A map that was moved by hand stays where it is. */
    show(next: Graph, places: Layout) {
      graph = next;
      layout = places;
      byLinks = next.lights.map((_, i) => i);
      byLinks.sort((a, b) => (next.near[b]?.length ?? 0) - (next.near[a]?.length ?? 0) || a - b);
      hubs = byLinks.slice(0, HUBS).filter((i) => (next.near[i]?.length ?? 0) > 5).length;
      widths = new Float32Array(count());
      levels = new Float32Array(count()).fill(1);
      nameLevels = new Float32Array(count());
      named = new Set();
      lefts = new Set();
      namesFor = "";
      lit = null;
      last = -1;
      dim = 0;
      if (!moved) {
        wanted = allOf(bounds(), size);
        camera = wanted;
      }
      wake();
    },
    /** Brings out one light and its neighbours. `keys` draws a ring and brings it into view. */
    light(at: number | null, keys = false) {
      if (at === lit && ring === keys) return;
      lit = at;
      ring = keys;
      if (at !== null) {
        last = at;
        const [x, y] = [layout?.x[at] ?? 0, layout?.y[at] ?? 0];
        if (keys && size.width) {
          const next = reveal(wanted, { x, y }, size);
          if (Math.abs(next.x - wanted.x) + Math.abs(next.y - wanted.y) > 0.5) {
            moved = true;
            wanted = next;
          }
        }
      }
      wake();
    },
    zoom,
    /** All of it in view again. */
    all() {
      moved = false;
      wanted = allOf(bounds(), size);
      wake();
    },
    resize(width: number, height: number) {
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      const [dx, dy] = [(width - size.width) / 2, (height - size.height) / 2];
      size = { width, height };
      wanted = moved ? { k: wanted.k, x: wanted.x + dx, y: wanted.y + dy } : allOf(bounds(), size);
      camera = wanted;
      // Changing the size wipes the canvas, so it is drawn again before anybody sees that.
      if (layout?.settled()) paintAll();
      wake();
    },
    /** The theme changed, or the letters arrived. */
    repaint() {
      paint = undefined;
      widths.fill(0);
      namesFor = "";
      wake();
    },
    stop() {
      cancelAnimationFrame(frame);
      // A picture that is still wanted must not start again after this.
      layout = undefined;
      frame = -1;
      for (const [name, does] of Object.entries(events)) {
        canvas.removeEventListener(name, does as EventListener);
      }
    },
  };
}

export type Scene = ReturnType<typeof createScene>;
