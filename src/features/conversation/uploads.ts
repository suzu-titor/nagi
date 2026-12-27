/** Pictures and files for a message to Build. The core keeps them, and here they are shown. */
import { createSignal } from "solid-js";
import type { ContextAttachment } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { inWords } from "./message";
import { addContext, currentPlace, setNotice } from "./state";

const MB = 1024 * 1024;
const MAX_PICTURE = 10 * MB;
const MAX_FILE = 25 * MB;
/** Text this long is pasted as a file, so that the box stays a box. */
export const LONG_PASTE = 32 * 1024;
/** What the assistants can look at. Anything else goes along as a file. */
const PICTURES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export type Upload = Extract<ContextAttachment, { kind: "image" | "upload" }>;
export const isUpload = (item: ContextAttachment): item is Upload =>
  item.kind === "image" || item.kind === "upload";

export const fileSize = (bytes: number) =>
  bytes < 1024
    ? `${bytes} bytes`
    : bytes < MB
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / MB).toFixed(1)} MB`;

const [coming, setComing] = createSignal(0);
/** How many are still being taken in. A message waits for them. */
export const uploading = coming;

const [shown, setShown] = createSignal<ReadonlyMap<string, string>>(new Map());
const asked = new Set<string>();
/** The address of a picture, once it is here. */
export function pictureOf(id: string): string | undefined {
  const here = shown().get(id);
  if (!here && !asked.has(id)) {
    asked.add(id);
    call("upload_show", { id })
      .then((src) => src && setShown((now) => new Map(now).set(id, src)))
      // It may only be out of reach for now.
      .catch(() => asked.delete(id));
  }
  return here;
}

const read = (file: File) =>
  new Promise<string>((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result));
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(file);
  });

/**
 * Takes files in, one after the other. What can't be taken is named, and the rest goes on.
 * Says whether all of them were taken.
 */
export async function addFiles(files: readonly File[]): Promise<boolean> {
  const place = currentPlace();
  const refused: string[] = [];
  setComing((n) => n + files.length);
  for (const file of files) {
    try {
      const picture = PICTURES.has(file.type);
      const most = picture ? MAX_PICTURE : MAX_FILE;
      const title = file.name || (picture ? "Picture" : "File");
      if (file.size > most) {
        refused.push(`${title} is larger than ${fileSize(most)}.`);
        continue;
      }
      const src = await read(file).catch(() => null);
      if (src === null) {
        // A folder arrives as something that can't be read.
        refused.push(`${title} could not be read. Name a folder of the project with @.`);
        continue;
      }
      const type = file.type || "application/octet-stream";
      const data = src.slice(src.indexOf(",") + 1);
      const { id, bytes } = await call("upload_keep", { name: title, type, data });
      // Another conversation was opened meanwhile, and this was not meant for it.
      if (currentPlace() !== place) return true;
      if (picture) setShown((now) => new Map(now).set(id, src));
      if (!addContext({ kind: picture ? "image" : "upload", id, title, type, bytes })) return false;
    } catch (e) {
      refused.push(`${file.name || "The file"} was not added. ${inWords(e)}`);
    } finally {
      setComing((n) => n - 1);
    }
  }
  if (refused.length && currentPlace() === place) setNotice(refused.join(" "));
  return refused.length === 0;
}

/** Text too long for the box, as a file. It is never lost: at worst it goes along as words. */
export async function addLongText(text: string): Promise<void> {
  const title = "Pasted text";
  if (await addFiles([new File([text], `${title}.txt`, { type: "text/plain" })])) return;
  addContext({ kind: "note", id: crypto.randomUUID(), title, content: text, sources: [] });
}
