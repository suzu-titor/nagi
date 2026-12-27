import { createSignal } from "solid-js";
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import { saveSession, session, setSession, workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import {
  type Buffer,
  draftsOf,
  editBuffer,
  openBuffer,
  resolveConflict,
  saveBuffer,
} from "./buffers";
import { projectChanged } from "./review-state";

const [buffers, setBuffers] = createStore<Record<string, Buffer>>({});
const [openError, setOpenError] = createSignal<string | null>(null);
/** Pending jump-to-line request for the editor, cleared once applied. */
const [jumpTarget, setJumpTarget] = createSignal<{
  path: string;
  line: number;
  nonce: number;
} | null>(null);
let owner: string | undefined;

export { buffers, jumpTarget, openError, setJumpTarget };
export const openPath = () => session.activeFile;

/** Another window has had Build meanwhile. The files are read again when they are shown. */
export function letGoOfFiles(): void {
  owner = undefined;
  setBuffers(reconcile({}));
}

function requireProject(): string {
  const id = workspace()?.id;
  if (!id) throw new Error("Open a project first.");
  return id;
}

/** Drops buffers from the previous project. Their drafts are in its session. */
function own(id: string): void {
  if (owner === id) return;
  owner = id;
  setBuffers(reconcile({}));
  setOpenError(null);
}

function remember(): void {
  const kept = { ...unwrap(session.drafts) };
  // Files that are not loaded yet keep the draft they already had.
  for (const path of Object.keys(buffers)) delete kept[path];
  const drafts = { ...kept, ...draftsOf(Object.values(unwrap(buffers))) };
  setSession(
    produce((s) => {
      s.drafts = drafts;
    }),
  );
  saveSession();
}

export async function loadFile(path: string): Promise<void> {
  const id = requireProject();
  own(id);
  if (buffers[path]) return;
  try {
    const next = await openBuffer(path, unwrap(session.drafts), (p) =>
      call("file_read", { workspaceId: id, path: p }),
    );
    if (workspace()?.id !== id || buffers[path]) return;
    setBuffers(path, next);
    setOpenError(null);
  } catch (e) {
    if (workspace()?.id === id) setOpenError(e instanceof Error ? e.message : String(e));
  }
}

export function openFile(path: string, line?: number | null): void {
  setSession(
    produce((s) => {
      if (!s.openFiles.includes(path)) s.openFiles.push(path);
      s.activeFile = path;
    }),
  );
  if (typeof line === "number" && Number.isFinite(line) && line >= 1) {
    setJumpTarget({ path, line: Math.floor(line), nonce: Date.now() + Math.random() });
  }
  saveSession();
}

export function closeFile(path: string): void {
  setSession(
    produce((s) => {
      const at = s.openFiles.indexOf(path);
      if (at >= 0) s.openFiles.splice(at, 1);
      if (s.activeFile === path) s.activeFile = s.openFiles[Math.max(0, at - 1)] ?? null;
      delete s.drafts[path];
    }),
  );
  setBuffers(produce((all) => void delete all[path]));
  saveSession();
}

export function edit(path: string, text: string): void {
  const buffer = buffers[path];
  if (!buffer || buffer.text === text) return;
  setBuffers(path, editBuffer(unwrap(buffer), text));
  remember();
}

export async function save(path: string): Promise<void> {
  const id = requireProject();
  const buffer = buffers[path];
  if (!buffer || buffer.state === "clean" || buffer.state === "saving") return;
  if (buffer.state === "conflict") return;
  const sent = { ...unwrap(buffer) };
  setBuffers(path, "state", "saving");
  const next = await saveBuffer(
    sent,
    () => (owner === id ? unwrap(buffers)[path] : undefined),
    (p, text, baseHash) => call("file_write", { workspaceId: id, path: p, text, baseHash }),
  );
  if (!next || owner !== id) return;
  setBuffers(path, next);
  remember();
  if (next.base.hash !== sent.base.hash) projectChanged();
}

export async function settleConflict(path: string, keep: "mine" | "disk"): Promise<void> {
  const id = requireProject();
  const disk = await call("file_read", { workspaceId: id, path });
  const buffer = buffers[path];
  if (!buffer || owner !== id) return;
  setBuffers(path, resolveConflict(unwrap(buffer), disk, keep));
  remember();
  if (keep === "mine") await save(path);
}

/** Picks up outside edits in files without unsaved work, for example after
 * accepting an agent's changes. Files with unsaved work become a conflict. */
export async function refreshOpenFiles(): Promise<void> {
  const id = workspace()?.id;
  if (!id || owner !== id) return;
  await Promise.all(
    Object.keys(buffers).map(async (path) => {
      const disk = await call("file_read", { workspaceId: id, path }).catch(() => null);
      const buffer = buffers[path];
      if (!disk || !buffer || owner !== id || disk.hash === buffer.base.hash) return;
      if (buffer.state === "clean") {
        setBuffers(path, { ...unwrap(buffer), text: disk.text, base: disk });
      } else if (buffer.state !== "saving") {
        setBuffers(path, "state", "conflict");
      }
    }),
  );
}
