import { open } from "@tauri-apps/plugin-dialog";
import { createEffect, createSignal, onCleanup } from "solid-js";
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
} from "../../lib/app-state";
import type { Bookmark, PanelState, Settings, Shortcut, Workspace } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { showToast } from "../../ui";
import { crossfade } from "../../ui/motion";
import { endPreview } from "../build";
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
  setBookmarks(await call("bookmark_list", { workspaceId: current.id }));
}

export function patchPanels(patch: Partial<PanelState>, save = true): void {
  setSession("panels", session.layout, patch);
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

export function removeSite(list: "shortcuts" | "pinnedSites", site: Shortcut): void {
  const before = settings()?.[list] ?? [];
  void saveSettings({ [list]: before.filter((s) => s.id !== site.id) });
  showToast(`Removed ${site.title}`, {
    action: { label: "Undo", run: () => void saveSettings({ [list]: before }) },
  });
}

export async function reorderTabs(ids: string[]): Promise<void> {
  const current = workspace();
  if (!current) return;
  const before = tabs.map((t) => ({ ...t }));
  const byId = new Map(before.map((t) => [t.id, t]));
  setTabs(
    reconcile(
      ids.flatMap((id, position) => {
        const tab = byId.get(id);
        return tab ? [{ ...tab, position }] : [];
      }),
    ),
  );
  await attempt("Couldn't save the new tab order", async () => {
    try {
      await call("tab_reorder", { workspaceId: current.id, ids });
    } catch (cause) {
      setTabs(reconcile(sortTabs(before)));
      throw cause;
    }
  });
}

/** Asks for a folder and returns its project, or undefined if cancelled. */
export function pickFolder(): Promise<Workspace | undefined> {
  return attempt("Couldn't open that folder", async () => {
    const path = await open({ directory: true, multiple: false, title: "Open a project folder" });
    if (typeof path !== "string") return undefined;
    const opened = await call("workspace_open_folder", { path });
    setWorkspaces(await call("workspace_list"));
    return opened;
  });
}

export function createSample(): Promise<Workspace | undefined> {
  return attempt("Couldn't create the sample project", async () => {
    const sample = await call("workspace_create_sample");
    setWorkspaces(await call("workspace_list"));
    return sample;
  });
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

/** Keeps the document's theme and transparency in step with settings and Windows. */
export function useAppearance(): void {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const solid = matchMedia("(prefers-reduced-transparency: reduce)");
  const [system, setSystem] = createSignal({ dark: dark.matches, solid: solid.matches });
  const update = () => setSystem({ dark: dark.matches, solid: solid.matches });
  dark.addEventListener("change", update);
  solid.addEventListener("change", update);
  onCleanup(() => {
    dark.removeEventListener("change", update);
    solid.removeEventListener("change", update);
  });
  let apply = () => {};
  /** The theme on screen, once the settings have said what it is. */
  let shown: string | undefined;
  createEffect(() => {
    const root = document.documentElement;
    const choice = settings()?.theme ?? "system";
    const theme = choice === "system" ? (system().dark ? "dark" : "light") : choice;
    const solidly = settings()?.reduceTransparency || system().solid;
    // The title bar continues whatever is at the top of the window.
    const sky = (settings()?.greeting ?? "sky") === "sky";
    const [bar, ink] = workspace()
      ? ["--chrome", "--ink"]
      : [sky ? "--sky-top" : "--page", "--page-ink"];
    // A crossfade calls back later, by when this may have run again.
    apply = () => {
      root.dataset.theme = theme;
      root.toggleAttribute("data-solid", solidly);
      const style = getComputedStyle(root);
      const colour = (name: string) =>
        Number.parseInt(style.getPropertyValue(name).trim().slice(1), 16);
      const dark = theme === "dark";
      void call("app_appearance", { dark, bar: colour(bar), ink: colour(ink) }).catch(() => {});
    };
    const changed = shown !== undefined && shown !== theme;
    if (settings()) shown = theme;
    if (changed) crossfade(() => apply());
    else apply();
  });
}
