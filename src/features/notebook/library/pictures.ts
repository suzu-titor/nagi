/** Pictures on covers: loaded once each, and made small before they are kept. */
import { createStore } from "solid-js/store";
import type { Notebook } from "../../../lib/contracts";
import { call } from "../../../lib/ipc";

/** By the picture's name, which is new for every new picture. */
const [pictures, setPictures] = createStore<Record<string, string>>({});
const asked = new Set<string>();

/** Null while it loads, and when there is none. The cover then shows its symbol. */
export function pictureOf(book: Notebook): string | null {
  const name = book.picture;
  if (!name) return null;
  if (!asked.has(name)) {
    asked.add(name);
    void call("notebook_picture", { workspaceId: book.workspaceId, id: book.id })
      .then((data) => data && setPictures(name, data))
      .catch(() => asked.delete(name));
  }
  return pictures[name] ?? null;
}

/** Sharp on a cover at twice its size on screen. */
const WIDTH = 480;
const HEIGHT = 480;

/** The middle of a picture, as the cover shows it. Throws when the file is no picture. */
export async function smallPicture(file: Blob): Promise<string> {
  const image = await createImageBitmap(file);
  try {
    const scale = Math.max(WIDTH / image.width, HEIGHT / image.height);
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const [w, h] = [image.width * scale, image.height * scale];
    const drawing = canvas.getContext("2d");
    if (!drawing) throw new Error("No canvas");
    drawing.imageSmoothingQuality = "high";
    drawing.drawImage(image, (WIDTH - w) / 2, (HEIGHT - h) / 2, w, h);
    return canvas.toDataURL("image/webp", 0.86);
  } finally {
    image.close();
  }
}
/** The part of a data address that is kept. */
export const base64Of = (address: string) => address.slice(address.indexOf(",") + 1);
