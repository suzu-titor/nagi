import { open } from "@tauri-apps/plugin-dialog";
import { createSignal } from "solid-js";
import { reconcile } from "solid-js/store";
import {
  saveSession,
  session,
  setSession,
  setSettings,
  setTabs,
  settings,
  setWorkspace,
  setWorkspaces,
  tabs,
  workspace,
  workspaces,
} from "../../lib/app-state";
import type { Space } from "../../lib/commands/spaces";
import type { Bookmark, PanelState, Settings, Shortcut, Workspace } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { showToast } from "../../ui";
import { endPreview } from "../build";
import { takeIn } from "../spaces/state";
import { sortTabs } from "./reorder";

/** Bookmarks visible in the open project. */
export const [bookmarks, setBookmarks] = createSignal<Bookmark[]>([]);

/** Runs something the user asked for and says plainly when it fails. */
export async function attempt<T>(
  problem: string,
  work: () => T | Promise<T>,
): Promise<T | undefined> {
  try {
    return await work();
  } catch (cause) {
    const reason = cause instanceof AppError ? cause.message : "Try again.";
    showToast(`${problem}. ${reason}`, { error: true });
    return undefined;
  }
}

export async function refreshBookmarks(): Promise<void> {
  const current = workspace();
  if (!current) return;
  // Those brought over from another browser belong to no project, and show in all of them.
  const [own, everywhere] = await Promise.all(
    [current.id, null].map((workspaceId) => call("bookmark_list", { workspaceId })),
  );
  if (workspace()?.id !== current.id) return;
  setBookmarks([...(own ?? []), ...(everywhere ?? [])]);
}

export function patchPanels(patch: Partial<PanelState>, save = true): void {
  setSession("panels", session.layout, patch);
  // The sidebar is as wide in every workspace.
  if (patch.rail !== undefined) {
    setSession("panels", ["browse", "research", "build"], "rail", patch.rail);
  }
  if (save) saveSession();
}

let saving: Promise<unknown> = Promise.resolve();

/** Applies at once, saves in order, and goes back if the save fails. */
export function saveSettings(patch: Partial<Settings>): Promise<unknown> {
  const before = settings();
  if (!before) return Promise.resolve();
  const next = { ...before, ...patch };
  setSettings(next);
  saving = saving.then(() =>
    attempt("Couldn't save settings", async () => {
      try {
        await call("settings_save", { settings: next });
      } catch (cause) {
        if (settings() === next) setSettings(before);
        throw cause;
      }
    }),
  );
  return saving;
}

type Sections = {
  [K in keyof Settings as Settings[K] extends unknown[] | string | number | boolean
    ? never
    : K]: Settings[K];
};

/** Changes part of one section, such as the corners in `look`. */
export function saveSection<K extends keyof Sections>(
  section: K,
  patch: Partial<Sections[K]>,
): Promise<unknown> {
  const now = settings();
  return now ? saveSettings({ [section]: { ...now[section], ...patch } }) : Promise.resolve();
}

/** Adds a site, or replaces the one with the same id. */
export function putSite(list: "shortcuts" | "pinnedSites", site: Shortcut): Promise<unknown> {
  const sites = settings()?.[list] ?? [];
  const known = sites.some((s) => s.id === site.id);
  return saveSettings({
    [list]: known ? sites.map((s) => (s.id === site.id ? site : s)) : [...sites, site],
  });
}

export function removeSite(
  list: "shortcuts" | "pinnedSites",
  site: Shortcut,
  options?: { message?: string; onUndo?: () => void },
): void {
  const before = settings()?.[list] ?? [];
  const at = before.findIndex((s) => s.id === site.id);
  void saveSettings({ [list]: before.filter((s) => s.id !== site.id) });
  showToast(options?.message ?? `Removed ${site.title}`, {
    action: {
      label: "Undo",
      run: () => {
        // Only this one goes back. Others may have been added since.
        const now = settings()?.[list] ?? [];
        if (at >= 0 && !now.some((s) => s.id === site.id))
          void saveSettings({ [list]: [...now.slice(0, at), site, ...now.slice(at)] });
        options?.onUndo?.();
      },
    },
  });
}

/** Saves a new order, and with `groups` which group each tab is in. */
export async function reorderTabs(ids: string[], groups?: (string | null)[]): Promise<void> {
  const current = workspace();
  if (!current) return;
  const before = tabs.map((t) => ({ ...t }));
  const byId = new Map(before.map((t) => [t.id, t]));
  setTabs(
    reconcile(
      ids.flatMap((id, position) => {
        const tab = byId.get(id);
        const groupId = groups ? (groups[position] ?? null) : tab?.groupId;
        return tab ? [{ ...tab, position, groupId }] : [];
      }),
    ),
  );
  await attempt("Couldn't save the new tab order", async () => {
    try {
      await call("tab_reorder", { workspaceId: current.id, ids, groups });
    } catch (cause) {
      setTabs(reconcile(sortTabs(before)));
      throw cause;
    }
  });
}

/** Asks for a folder and returns its project, or undefined if cancelled. */
export function pickFolder(space?: Pick<Space, "id">): Promise<Workspace | undefined> {
  return attempt("Couldn't open that folder", async () => {
    const path = await open({ directory: true, multiple: false, title: "Open a project folder" });
    if (typeof path !== "string") return undefined;
    const before = workspaces();
    const opened = await call("workspace_open_folder", { path });
    await takeIn(opened, before, space);
    setWorkspaces(await call("workspace_list"));
    return opened;
  });
}

/** Makes a new trusted project in Nagi's own projects folder, placed in `space` if given. */
export async function makeProject(name: string, space?: Pick<Space, "id">): Promise<Workspace> {
  const before = workspaces();
  const made = await call("project_new", { name });
  await takeIn(made, before, space);
  setWorkspaces(await call("workspace_list"));
  return made;
}

export function isSampleWorkspace(target: Workspace | null | undefined): boolean {
  return !!target?.path && /(?:^|[\\/])samples[\\/]Harbour tides$/i.test(target.path);
}

export function createSample(): Promise<Workspace | undefined> {
  return attempt("Couldn't create the sample project", async () => {
    const sample = await call("workspace_create_sample");
    setWorkspaces(await call("workspace_list"));
    return sample;
  });
}

/** Creates (or reopens) the sample project and opens its live page right away. */
export async function openSample(
  actions: {
    openWorkspace: (workspace: Workspace) => unknown;
    newTab: (url?: string) => unknown;
  },
  beforeOpen?: () => unknown,
): Promise<Workspace | undefined> {
  const sample = await createSample();
  if (!sample) return undefined;
  if (beforeOpen) await beforeOpen();
  await attempt(`Couldn't open ${sample.name}`, () => actions.openWorkspace(sample));
  const url = await call("preview_start", {
    workspaceId: sample.id,
    command: null,
    runId: null,
  }).catch(() => null);
  if (url) {
    await attempt("Couldn't open the sample page", () => actions.newTab(url));
  }
  return sample;
}

/** Removes the sample project from Nagi and puts its folder into the Recycle Bin. */
export async function removeSample(target: Workspace, close?: () => unknown): Promise<boolean> {
  const done = await attempt(`Couldn't remove ${target.name}`, async () => {
    if (workspace()?.id === target.id && close) await close();
    await call("workspace_forget", { id: target.id });
    setWorkspaces(await call("workspace_list"));
    return true;
  });
  if (done) showToast("Removed the sample project. Its folder is in the Recycle Bin.");
  return !!done;
}

export async function setTrusted(target: Workspace, trusted: boolean): Promise<boolean> {
  const updated = await attempt(
    trusted ? "Couldn't trust this project" : "Couldn't stop trusting this project",
    () => call("workspace_set_trusted", { id: target.id, trusted }),
  );
  if (!updated) return false;
  if (workspace()?.id === updated.id) setWorkspace(updated);
  setWorkspaces((all) => all.map((w) => (w.id === updated.id ? updated : w)));
  // The core has stopped the preview with the project's builds, so its page goes too.
  if (!trusted && workspace()?.id === updated.id) await endPreview();
  return true;
}
