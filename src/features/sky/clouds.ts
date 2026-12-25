/**
 * Colours the painted clouds. The pictures hold only light and shade over thickness, so
 * the same cloud stands in noon, dusk and moonlight, and opens or closes with the weather.
 */
import bankUrl from "../../../assets/sky/bank.webp";
import deckUrl from "../../../assets/sky/deck.webp";
import { rgb } from "../../lib/colour";
import { SHADES, smooth } from "./palette";

export interface Painting {
  width: number;
  height: number;
  /** Shade then thickness, two bytes a pixel. */
  data: Uint8Array;
}
export type Name = "bank" | "deck";

const URLS: Record<Name, string> = { bank: bankUrl, deck: deckUrl };
const known = new Map<Name, Promise<Painting>>();

async function read(name: Name): Promise<Painting> {
  const image = new Image();
  image.src = URLS[name];
  await image.decode();
  const { naturalWidth: width, naturalHeight: whole } = image;
  const height = whole / 2;
  const canvas = new OffscreenCanvas(width, whole);
  const ink = canvas.getContext("2d", { willReadFrequently: true });
  if (!ink) throw new Error("No canvas");
  ink.drawImage(image, 0, 0);
  const all = ink.getImageData(0, 0, width, whole).data;
  const data = new Uint8Array(width * height * 2);
  const half = width * height * 4;
  for (let i = 0, o = 0; i < half; i += 4, o += 2) {
    data[o] = all[i] as number;
    data[o + 1] = all[half + i] as number;
  }
  return { width, height, data };
}

/** Read once, then kept. */
export function painting(name: Name): Promise<Painting> {
  const found = known.get(name);
  if (found) return found;
  const reading = read(name);
  known.set(name, reading);
  // A picture that could not be read is tried again next time.
  reading.catch(() => known.delete(name));
  return reading;
}

/**
 * Where a still picture is painted. The browser hands a canvas the graphics card painted
 * to Windows as a surface of its own, and then the words over it drop out now and again.
 * One the processor painted stays a picture like any other.
 */
export function stillInk(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return canvas.getContext("2d", { willReadFrequently: true });
}

/** The colour for each of the 256 shades, as red, green and blue. */
export function shades(cloud: readonly string[]): Uint8Array {
  const stops = cloud.map(rgb);
  const out = new Uint8Array(256 * 3);
  for (let v = 0; v < 256; v += 1) {
    const at = v / 255;
    let i = 1;
    while (i < SHADES.length - 1 && (SHADES[i] as number) < at) i += 1;
    const [low, high] = [SHADES[i - 1] as number, SHADES[i] as number];
    const by = (at - low) / (high - low);
    for (let c = 0; c < 3; c += 1) {
      const [a, b] = [stops[i - 1]?.[c] as number, stops[i]?.[c] as number];
      out[v * 3 + c] = Math.round(a + (b - a) * by);
    }
  }
  return out;
}

/** How solid each of the 256 thicknesses is when this much of the sky is closed. */
export function thickness(cover: number): Uint8Array {
  const out = new Uint8Array(256);
  // The lanes between the rolls close last.
  const from = 0.78 - 0.98 * cover;
  for (let v = 0; v < 256; v += 1) {
    out[v] = Math.round(255 * smooth(from, from + 0.3, v / 255) * smooth(0.05, 0.3, cover));
  }
  return out;
}

const AS_IT_IS = Uint8Array.from({ length: 256 }, (_, v) => v);

/** Paints onto the canvas, once or side by side `times` over. About ten milliseconds. */
export function colour(
  canvas: HTMLCanvasElement,
  from: Painting,
  cloud: readonly string[],
  solid: Uint8Array = AS_IT_IS,
  times = 1,
): void {
  const { width, height, data } = from;
  const paint = stillInk(canvas);
  if (!paint) return;
  if (canvas.width !== width * times) canvas.width = width * times;
  if (canvas.height !== height) canvas.height = height;
  const lut = shades(cloud);
  const image = new ImageData(width, height);
  const out = image.data;
  for (let i = 0, o = 0; o < out.length; i += 2, o += 4) {
    const tone = (data[i] as number) * 3;
    out[o] = lut[tone] as number;
    out[o + 1] = lut[tone + 1] as number;
    out[o + 2] = lut[tone + 2] as number;
    out[o + 3] = solid[data[i + 1] as number] as number;
  }
  for (let n = 0; n < times; n += 1) paint.putImageData(image, n * width, 0);
}
