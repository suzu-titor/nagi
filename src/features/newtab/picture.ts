/**
 * The person's own background picture. It is sized to the screen here, handed to
 * the core to keep, and measured once so words on it can be made readable.
 */
import { createResource } from "solid-js";
import { hex, luminance, type Rgb } from "../../lib/colour";
import { AppError, call } from "../../lib/ipc";

export const PICTURE_LIMIT = 8 * 1024 * 1024;
const TYPES = ["image/jpeg", "image/png", "image/webp"];
export const PICTURE_TYPES = TYPES.join(",");

/** The darkest, the lightest and the average colour of a picture, from its RGBA bytes. */
export function measure(pixels: Uint8ClampedArray): string[] {
  let dark: Rgb = [255, 255, 255];
  let light: Rgb = [0, 0, 0];
  let [lowest, highest] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
  const sum: Rgb = [0, 0, 0];
  const count = pixels.length / 4;
  for (let i = 0; i < pixels.length; i += 4) {
    const colour: Rgb = [pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0];
    const bright = luminance(hex(colour));
    if (bright < lowest) [lowest, dark] = [bright, colour];
    if (bright > highest) [highest, light] = [bright, colour];
    colour.forEach((v, c) => {
      sum[c] = (sum[c] as number) + v;
    });
  }
  return [dark, light, sum.map((v) => v / Math.max(1, count)) as Rgb].map(hex);
}

function canvas(width: number, height: number) {
  const made = document.createElement("canvas");
  made.width = Math.max(1, Math.round(width));
  made.height = Math.max(1, Math.round(height));
  const paint = made.getContext("2d", { willReadFrequently: true });
  if (!paint) throw new AppError("unavailable", "This picture could not be drawn.");
  // Clear parts of a picture would otherwise turn black.
  paint.fillStyle = "#ffffff";
  paint.fillRect(0, 0, made.width, made.height);
  return { made, paint };
}

/** Sizes the picked file to cover the screen, keeps it, and says what colours it has. */
export async function keepPicture(file: File): Promise<{ name: string; colors: string[] }> {
  if (!TYPES.includes(file.type)) {
    throw new AppError("invalid", "Choose a JPEG, PNG or WebP picture.");
  }
  if (file.size > PICTURE_LIMIT) throw new AppError("invalid", "The picture is larger than 8 MB.");
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new AppError("invalid", "That file is not a picture Nagi can show.");
  });
  const cover = Math.max(
    (screen.width * devicePixelRatio) / bitmap.width,
    (screen.height * devicePixelRatio) / bitmap.height,
  );
  const by = Math.min(1, cover);
  const full = canvas(bitmap.width * by, bitmap.height * by);
  full.paint.drawImage(bitmap, 0, 0, full.made.width, full.made.height);
  const small = canvas(160, (160 * full.made.height) / full.made.width);
  small.paint.drawImage(full.made, 0, 0, small.made.width, small.made.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((done) => full.made.toBlob(done, "image/jpeg", 0.86));
  if (!blob) throw new AppError("unavailable", "This picture could not be saved.");
  const name = await call("newtab_picture_save", new Uint8Array(await blob.arrayBuffer()));
  const colors = measure(small.paint.getImageData(0, 0, small.made.width, small.made.height).data);
  return { name, colors };
}

const urls = new Map<string, Promise<string | undefined>>();

function read(name: string): Promise<string | undefined> {
  let url = urls.get(name);
  if (!url) {
    url = call("newtab_picture_read", { name }).then(
      (bytes) => URL.createObjectURL(new Blob([bytes])),
      () => {
        urls.delete(name);
        return undefined;
      },
    );
    urls.set(name, url);
  }
  return url;
}

/** An address for a kept picture, once it has been read. */
export function usePicture(name: () => string | null) {
  const [url] = createResource(() => name() ?? false, read);
  return () => (name() ? url.latest : undefined);
}
