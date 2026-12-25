/**
 * Unpacks the cloud pictures away from the interface. Unpacking takes several times the
 * memory of what is kept, and all of that goes when this worker ends.
 */
import { separate } from "./separate";

export interface Unpacked {
  width: number;
  height: number;
  data: Uint8Array<ArrayBuffer>;
}

self.onmessage = async ({ data: url }: MessageEvent<string>) => {
  const answer = (found: Unpacked | null) =>
    self.postMessage(found, { transfer: found ? [found.data.buffer] : [] });
  try {
    const picture = await createImageBitmap(await (await fetch(url)).blob());
    const { width, height: whole } = picture;
    const canvas = new OffscreenCanvas(width, whole);
    const ink = canvas.getContext("2d", { willReadFrequently: true });
    if (!ink) return answer(null);
    ink.drawImage(picture, 0, 0);
    picture.close();
    const height = whole / 2;
    answer({ width, height, data: separate(ink.getImageData(0, 0, width, whole).data) });
  } catch {
    answer(null);
  }
};
