import { createSignal } from "solid-js";
import {
  previewTabId,
  saveSession,
  session,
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
/** The project whose preview is starting or running. */
let owner: string | null = null;
/** Goes up with every start and stop, so an answer to an earlier one is dropped. */
let turn = 0;
/** Stops go to the native side before the next start, or they would end that one too. */
let stopping: Promise<unknown> = Promise.resolve();

const quietly = (work: Promise<unknown>) => work.catch(() => {});

export async function startPreview(): Promise<void> {
  const id = workspace()?.id;
  if (!id || status() === "starting") return;
  turn += 1;
  const mine = turn;
  owner = id;
  setStatus("starting");
  setError(null);
  const line = command().trim() || null;
  const runId = previewRun();
  /** A newer preview of the same project has already replaced this one natively. */
  const discard = async () => {
    if (owner !== id) await quietly(call("preview_stop", { workspaceId: id }));
  };
  try {
    await stopping;
    if (mine !== turn) return;
    const tid = session.talks.build.threadId;
    const url = await call("preview_start", {
      workspaceId: id,
      command: line,
      runId,
      ...(tid ? { threadId: tid } : {}),
    });
    if (mine !== turn) return await discard();
    const tab = await call("tab_create", { workspaceId: id, url, preview: true });
    if (mine !== turn) {
      await quietly(call("tab_close", { id: tab.id }));
      return await discard();
    }
    setSession("previewUrl", url);
    saveSession();
    setPreviewTabId(tab.id);
    setStatus("running");
  } catch (e) {
    if (mine !== turn) return;
    // A server may be running even though its page could not be opened.
    void stopPreview();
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
  const restart = runId ? !command().trim() : status() === "running";
  // Not awaited: the run and the start must change together, or two calls cross.
  void stopPreview();
  setPreviewRun(runId);
  if (restart) await startPreview();
}

/**
 * Goes back to the project when the proposed files are gone. It stays stopped:
 * nobody asked for the project's command to run.
 */
export function leaveProposal(): void {
  void stopPreview();
  setPreviewRun(null);
}

/** Closing a project forgets what was being previewed. */
export async function endPreview(): Promise<void> {
  const stopped = stopPreview();
  setPreviewRun(null);
  setCommand("");
  await stopped;
}

/** Also ends a preview that is still starting. */
export function stopPreview(): Promise<unknown> {
  turn += 1;
  const [id, tab] = [owner, previewTabId()];
  owner = null;
  setPreviewTabId(null);
  setStatus("idle");
  setError(null);
  stopping = stopping.then(async () => {
    if (tab) await quietly(call("tab_close", { id: tab }));
    if (id) await quietly(call("preview_stop", { workspaceId: id }));
  });
  return stopping;
}

export function reloadPreview(): void {
  const id = previewTabId();
  if (id) void quietly(call("browser_reload", { id }));
}
