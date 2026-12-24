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
/** Set when someone came to the preview from changes that are not in the project yet. */
export const [previewingProposal, setPreviewingProposal] = createSignal(false);
let owner: string | null = null;

const quietly = (work: Promise<unknown>) => work.catch(() => {});

export async function startPreview(command: string): Promise<void> {
  const id = workspace()?.id;
  if (!id || status() === "starting") return;
  setStatus("starting");
  setError(null);
  owner = id;
  try {
    const url = await call("preview_start", { workspaceId: id, command: command.trim() || null });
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
