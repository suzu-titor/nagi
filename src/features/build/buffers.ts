import type { FileContent, SessionState } from "../../lib/contracts";
import { AppError } from "../../lib/ipc";

/** One open file. `text` is what is on screen, `base` is what was loaded. */
export interface Buffer {
  path: string;
  text: string;
  base: FileContent;
  state: "clean" | "dirty" | "saving" | "conflict" | "failed";
  message: string | null;
}

type Read = (path: string) => Promise<FileContent>;
type Write = (path: string, text: string, baseHash: string) => Promise<FileContent>;

/** Opens a file, putting back an unsaved draft if there is one. If the file
 * changed since the draft was started the person decides which one to keep. */
export async function openBuffer(
  path: string,
  drafts: SessionState["drafts"],
  read: Read,
): Promise<Buffer> {
  const base = await read(path);
  const draft = drafts[path];
  if (!draft || draft.text === base.text) {
    return { path, text: base.text, base, state: "clean", message: null };
  }
  const moved = draft.baseHash !== base.hash;
  return {
    path,
    text: draft.text,
    base: moved ? { ...base, hash: draft.baseHash } : base,
    state: moved ? "conflict" : "dirty",
    message: null,
  };
}

export function editBuffer(buffer: Buffer, text: string): Buffer {
  if (buffer.state === "conflict" || buffer.state === "saving") return { ...buffer, text };
  return { ...buffer, text, state: text === buffer.base.text ? "clean" : "dirty", message: null };
}

/** Saves, then folds the result into whatever is on screen by then. */
export async function saveBuffer(
  sent: Buffer,
  latest: () => Buffer | undefined,
  write: Write,
): Promise<Buffer | undefined> {
  try {
    const base = await write(sent.path, sent.text, sent.base.hash);
    const now = latest();
    if (!now) return undefined;
    // Typing may have continued during the save. Keep it, marked unsaved.
    return { ...now, base, state: now.text === base.text ? "clean" : "dirty", message: null };
  } catch (cause) {
    const now = latest();
    if (!now) return undefined;
    if (cause instanceof AppError && cause.code === "changed_on_disk") {
      return { ...now, state: "conflict", message: null };
    }
    const reason = cause instanceof Error ? cause.message : String(cause);
    return { ...now, state: "failed", message: reason };
  }
}

/** Ends a conflict. "mine" can then be saved over the file on disk. */
export function resolveConflict(buffer: Buffer, disk: FileContent, keep: "mine" | "disk"): Buffer {
  const text = keep === "mine" ? buffer.text : disk.text;
  return {
    ...buffer,
    base: disk,
    text,
    state: text === disk.text ? "clean" : "dirty",
    message: null,
  };
}

/** Drafts to keep in the session, so a crash or restart loses nothing. */
export function draftsOf(buffers: Buffer[]): SessionState["drafts"] {
  return Object.fromEntries(
    buffers
      .filter((b) => b.state !== "clean")
      .map((b) => [b.path, { text: b.text, baseHash: b.base.hash }]),
  );
}
