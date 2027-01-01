/**
 * What a launch shows, links handed over by Windows, and whether a project's tabs
 * come back.
 */
import { settings, tabs, workspace, workspaces } from "../../lib/app-state";
import type { Workspace } from "../../lib/contracts";
import { call, on } from "../../lib/ipc";
import { showToast } from "../../ui";
import { attempt } from "../shell/data";
import { showPage } from "../shell/navigate";
import { NEW_TAB } from "../shell/sites";

const opened = new Set<string>();

export interface Opener {
  openWorkspace: (target: Workspace) => unknown;
  newTab: (url?: string) => unknown;
  selectTab: (id: string) => unknown;
  closeTab: (id: string) => unknown;
}

/** Opens a link in the project on screen, or without one in the place for browsing. */
export async function openLink(url: string, actions: Opener): Promise<void> {
  if (!workspace()) await actions.openWorkspace(await call("workspace_browsing"));
  // On screen in every mode: over a notebook, and next to Build.
  await showPage(url, null, actions);
}

/** Runs once, when the projects and settings are loaded. */
export async function startUp(actions: Opener): Promise<void> {
  const info = await call("app_startup");
  if (!info) return;
  if (info.recovered) {
    // Its tabs are the ones that were open a moment ago.
    if (info.lastWorkspaceId) opened.add(info.lastWorkspaceId);
    showToast("Nagi's window stopped working, so it was loaded again.", { error: true });
  }
  if (info.startup === "resume" && info.lastWorkspaceId) {
    const last = workspaces().find((w) => w.id === info.lastWorkspaceId);
    const target = last ?? (await call("workspace_browsing"));
    if (target.id === info.lastWorkspaceId) await actions.openWorkspace(target);
  }
  for (const url of info.launchUrls) await openLink(url, actions);
}

/** A link clicked in another program while Nagi was open. */
export function followLinks(actions: Opener): () => void {
  const stop = on("app:open-url", ({ url }) => {
    void attempt("Couldn't open that link", () => openLink(url, actions));
  });
  return () => void stop.then((off) => off());
}

/**
 * With "Bring back open tabs" off, the first time a project opens in a run its tabs are
 * closed, which keeps them for "Reopen closed tab". Pinned tabs stay.
 */
export async function freshStart(actions: Opener): Promise<void> {
  const id = workspace()?.id;
  if (!id || opened.has(id)) return;
  opened.add(id);
  if (settings()?.general.restoreTabs !== false) return;
  const old = tabs.filter((t) => !t.pinned);
  if (old.length === 1 && old[0]?.url === NEW_TAB) return;
  // A project without any tab gets its first one anyway.
  if (tabs.length === 0) return;
  const ids = old.map((t) => t.id);
  await actions.newTab();
  for (const tab of ids) await actions.closeTab(tab);
}

/** For tests, which open the same projects again. */
export function forgetOpened(): void {
  opened.clear();
}
