import { batch, createSignal } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import type { SessionState, Settings, Tab, TabGroup, TabRuntime, Workspace } from "./contracts";
import { call } from "./ipc";
import { defaultSession, normalizeSession } from "./session";

const SAVE_DELAY = 400;

export const [workspace, setWorkspace] = createSignal<Workspace | null>(null);
export const [workspaces, setWorkspaces] = createSignal<Workspace[]>([]);
export const [settings, setSettings] = createSignal<Settings | null>(null);
export const [session, setSession] = createStore<SessionState>(defaultSession());
export const [tabs, setTabs] = createStore<Tab[]>([]);
/** The project's tab groups, also those whose tabs are all closed for now. */
export const [tabGroups, setTabGroups] = createStore<TabGroup[]>([]);
export const [runtime, setRuntime] = createStore<Record<string, TabRuntime>>({});

/** The page showing the running preview. It is not one of the listed tabs. */
export const [previewTabId, setPreviewTabId] = createSignal<string | null>(null);

/**
 * Counts open overlays. Native pages always draw above the interface, so the
 * browser pane shows a still picture of the page while this is above zero.
 */
export const [overlays, setOverlays] = createSignal(0);

let timer: ReturnType<typeof setTimeout> | undefined;
let pending: { workspaceId: string; state: SessionState } | null = null;
let writing: Promise<unknown> = Promise.resolve();

/** Call after any change to `session`. Saves shortly afterwards. */
export function saveSession(): void {
  const current = workspace();
  if (!current) return;
  pending = { workspaceId: current.id, state: structuredClone(unwrap(session)) };
  clearTimeout(timer);
  timer = setTimeout(() => void flushSession().catch(() => {}), SAVE_DELAY);
}

/** Writes any waiting change now. Run before switching workspace or closing. */
export function flushSession(): Promise<unknown> {
  clearTimeout(timer);
  const next = pending;
  pending = null;
  if (next) {
    writing = writing
      .catch(() => {})
      .then(() => call("session_save", next))
      .catch((error) => {
        // Keep the unsaved state so the next change or flush tries again.
        pending ??= next;
        throw error;
      });
  }
  return writing;
}

let latest = 0;
let switching: Promise<unknown> = Promise.resolve();

/** Runs one project change at a time, and skips any that a later one replaced. */
function change(work: () => Promise<void>): Promise<void> {
  latest += 1;
  const turn = latest;
  const done = switching.then(() => (turn === latest ? work() : undefined));
  switching = done.catch(() => {});
  return done;
}

export function openWorkspace(target: Workspace): Promise<void> {
  return change(async () => {
    if (workspace()) {
      await flushSession();
      await call("browser_hide_all");
    }
    const touched = await call("workspace_touch", { id: target.id });
    const [saved, savedTabs, savedGroups] = await Promise.all([
      call("session_load", { workspaceId: target.id }),
      call("tab_list", { workspaceId: target.id }),
      call("tab_group_list", { workspaceId: target.id }),
    ]);
    batch(() => {
      setTabGroups(reconcile(savedGroups ?? []));
      setTabs(reconcile(savedTabs));
      setRuntime(reconcile({}));
      setSession(reconcile(normalizeSession(saved)));
      setWorkspace(touched);
    });
  });
}

export function closeWorkspace(): Promise<void> {
  return change(async () => {
    await flushSession();
    await call("browser_hide_all");
    setWorkspace(null);
  });
}
