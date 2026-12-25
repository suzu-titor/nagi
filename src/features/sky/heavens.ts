/** The stars and the moon, each drawn once and then left alone. */
import { stillInk } from "./clouds";
import type { Moon } from "./sun";

/** The same numbers every time, so the stars stand where they stood. */
function dice(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 48_271) % 2_147_483_647;
    return s / 2_147_483_647;
  };
}

/** A few, more of them high up, and only some of those bright. */
export function drawStars(canvas: HTMLCanvasElement, width: number, height: number): void {
  const scale = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const paint = stillInk(canvas);
  if (!paint) return;
  paint.scale(scale, scale);
  const next = dice(20_261);
  const many = Math.min(170, Math.round((width * height) / 8500));
  for (let i = 0; i < many; i += 1) {
    const x = next() * width;
    const y = next() ** 1.5 * height * 0.86;
    const bright = next() ** 5;
    const warm = next();
    const size = 0.45 + bright * 1.05;
    paint.globalAlpha = (0.22 + 0.68 * bright) * (1 - 0.75 * (y / height));
    paint.fillStyle = warm > 0.8 ? "#ffe9cf" : warm < 0.3 ? "#d3e0ff" : "#f4f5fa";
    paint.beginPath();
    paint.arc(x, y, size, 0, 7);
    paint.fill();
  }
}

/** The dark plains on its face: across, down, size, depth. */
const SEAS = [
  [-0.36, -0.42, 0.3, 0.8],
  [0.18, -0.4, 0.22, 0.75],
  [0.38, -0.08, 0.25, 0.8],
  [-0.5, 0.02, 0.36, 0.7],
  [-0.22, 0.4, 0.24, 0.6],
  [0.6, 0.18, 0.15, 0.55],
  [0.68, -0.3, 0.11, 0.7],
] as const;

/** Tonight's moon: its real phase, the dark part just to be made out. */
export function drawMoon(canvas: HTMLCanvasElement, size: number, moon: Moon, south: boolean) {
  const scale = Math.min(2, devicePixelRatio || 1) * 1.5;
  const wide = Math.round(size * scale);
  canvas.width = wide;
  canvas.height = wide;
  const paint = stillInk(canvas);
  if (!paint) return;
  const image = paint.createImageData(wide, wide);
  const angle = moon.phase * 2 * Math.PI;
  // Where the light comes from: behind it when new, from in front when full.
  const [sx, sz] = [Math.sin(angle), -Math.cos(angle)];
  // It leans a little, as it does when seen from the middle latitudes.
  const lean = (south ? Math.PI : 0) - 0.35;
  const [lx, ly] = [Math.cos(lean), Math.sin(lean)];
  const r = wide / 2 - 1;
  for (let y = 0; y < wide; y += 1) {
    for (let x = 0; x < wide; x += 1) {
      const [px, py] = [(x + 0.5 - wide / 2) / r, (y + 0.5 - wide / 2) / r];
      const d = Math.hypot(px, py);
      const edge = Math.min(1, Math.max(0, (1 - d) * r + 0.5));
      if (!edge) continue;
      const [mx, my] = [px * lx + py * ly, -px * ly + py * lx];
      const mz = Math.sqrt(Math.max(0, 1 - mx * mx - my * my));
      const lit = Math.min(1, Math.max(0, (mx * sx + mz * sz) * 5 + 0.12));
      let face = 1;
      for (const [cx, cy, size, depth] of SEAS) {
        const near =
          Math.hypot(mx - cx, (my - cy) * 1.1) / size + Math.sin(mx * 19 + my * 13) * 0.09;
        face -= 0.17 * depth * Math.min(1, Math.max(0, (1.05 - near) * 2.6));
      }
      const o = (y * wide + x) * 4;
      image.data[o] = 247 * face;
      image.data[o + 1] = 243 * face;
      image.data[o + 2] = 230 * face + 8 * (1 - face);
      image.data[o + 3] = 255 * edge * (0.055 + 0.945 * lit);
    }
  }
  paint.putImageData(image, 0, 0);
}

/** Its way over the sky in a night, from 6 in the evening to 6 in the morning, 0 to 1. */
export function moonWay(time: number): number {
  const now = new Date(time);
  const hours = (now.getHours() + now.getMinutes() / 60 + 6) % 24;
  return Math.min(1, Math.max(0, hours / 12));
}
