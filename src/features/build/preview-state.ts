import { createSignal } from "solid-js";
import {
  previewTabId,
  saveSession,
  setPreviewTabId,
  setSession,
  workspace,
} from "../../lib/app-state";
import { call } from "../../lib/ipc";

// Kept outside the pane: hiding the preview must not stop it.
export const [status, setStatus] = createSignal<"idle" | "starting" | "running">("idle");
export const [error, setError] = createSignal<string | null>(null);
/** The run whose proposed files are shown. Null shows the project itself. */
export const [previewRun, setPreviewRun] = createSignal<string | null>(null);
/** The command to run. Empty serves the files as they are. */
export const [command, setCommand] = createSignal("");
let owner: string | null = null;

const quietly = (work: Promise<unknown>) => work.catch(() => {});

export async function startPreview(): Promise<void> {
  const id = workspace()?.id;
  if (!id || status() === "starting") return;
  setStatus("starting");
  setError(null);
  owner = id;
  const line = command().trim() || null;
  try {
    const url = await call("preview_start", {
      workspaceId: id,
      command: line,
      runId: previewRun(),
    });
    if (owner !== id) {
      await quietly(call("preview_stop", { workspaceId: id }));
      return;
    }
    const tab = await call("tab_create", { workspaceId: id, url, preview: true });
    if (owner !== id) {
      await quietly(call("tab_close", { id: tab.id }));
      await quietly(call("preview_stop", { workspaceId: id }));
      return;
    }
    setSession("previewUrl", url);
    saveSession();
    setPreviewTabId(tab.id);
    setStatus("running");
  } catch (e) {
    if (owner !== id) return;
    owner = null;
    setStatus("idle");
    setError(e instanceof Error ? e.message : String(e));
  }
}

/**
 * Shows proposed files, or the project again when `runId` is null. Plain files
 * are shown straight away. A command waits for the person to start it, because
 * it would run the proposed code.
 */
export async function previewFrom(runId: string | null): Promise<void> {
  if (previewRun() === runId && status() !== "idle") return;
  const was = status();
  await stopPreview();
  setPreviewRun(runId);
  if (runId ? !command().trim() : was === "running") await startPreview();
}

/** Closing a project forgets what was being previewed. */
export async function endPreview(): Promise<void> {
  await stopPreview();
  setPreviewRun(null);
  setCommand("");
}

/** Also ends a preview that is still starting. */
export async function stopPreview(): Promise<void> {
  const [id, tab] = [owner, previewTabId()];
  owner = null;
  setPreviewTabId(null);
  setStatus("idle");
  setError(null);
  if (tab) await quietly(call("tab_close", { id: tab }));
  if (id) await quietly(call("preview_stop", { workspaceId: id }));
}

export function reloadPreview(): void {
  const id = previewTabId();
  if (id) void quietly(call("browser_reload", { id }));
}
