import { batch, createSignal, untrack } from "solid-js";
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import type {
  Layout,
  SessionState,
  Settings,
  Tab,
  TabGroup,
  TabRuntime,
  Workspace,
} from "./contracts";
import { call } from "./ipc";
import { defaultSession, normalizeSession, partOf } from "./session";
import { isAway, modesHere, ownWindow } from "./windows";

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

/** A saved session as this window can show it: only its own modes, and only tabs that it has. */
function suited(state: SessionState, own: readonly Tab[]): SessionState {
  if (isAway(state.layout)) state.layout = modesHere()[0] ?? "browse";
  // One of them can have been closed or moved away from another project's place in the sidebar.
  const has = (id: string | null) => own.some((t) => t.id === id);
  if (!has(state.splitTabId)) state.splitTabId = null;
  if (!has(state.activeTabId)) state.activeTabId = latestOf(own);
  return state;
}
const latestOf = (all: readonly Tab[]) =>
  [...all].sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0]?.id ?? null;

/** Where in a project to arrive, over what it was left with. */
export interface Arrival {
  layout?: Layout;
  tabId?: string;
}

const load = (workspaceId: string) =>
  Promise.all([
    call("session_load", { workspaceId }),
    call("tab_list", { workspaceId }),
    call("tab_group_list", { workspaceId }),
  ]);

/** Counts how often the core has put the pages of every tab out of sight. */
export const [putAway, setPutAway] = createSignal(0);

/**
 * Opens a project. `follows` is for a window that goes along with another one, and `state` is
 * what a new window starts from instead of what was saved.
 */
export function openWorkspace(
  target: Pick<Workspace, "id">,
  { follows, state, at }: { follows?: boolean; state?: SessionState | null; at?: Arrival } = {},
): Promise<void> {
  return change(async () => {
    const here = workspace();
    // Another project is read while this one is put away. The same one has to be saved first.
    const early = here && here.id !== target.id ? load(target.id) : null;
    early?.catch(() => {});
    if (here) await flushSession();
    // This also hides the pages of the project that was open here.
    const touched = await call("workspace_touch", {
      id: target.id,
      ...(follows ? { follows } : {}),
    });
    setPutAway((n) => n + 1);
    const [saved, savedTabs, savedGroups] = await (early ?? load(target.id));
    const next = normalizeSession(state ?? saved);
    if (at?.layout) next.layout = at.layout;
    if (at?.tabId && savedTabs.some((t) => t.id === at.tabId)) {
      if (next.splitTabId === at.tabId) next.splitTabId = null;
      next.activeTabId = at.tabId;
    }
    batch(() => {
      setTabGroups(reconcile(savedGroups ?? []));
      setTabs(reconcile(savedTabs));
      setRuntime(reconcile({}));
      setSession(reconcile(suited(next, savedTabs)));
      setWorkspace(touched);
    });
    if (at) saveSession();
    if (ownWindow()) await syncTabs();
  });
}

/** Tabs that are closed here already, and that the core still knows for a moment. */
export const closingTabs = new Set<string>();
let syncing: Promise<void> | null = null;
let stale = false;
/** Has exactly the tabs that are in this window, after some have come or gone. */
export function syncTabs(): Promise<void> {
  // One reading at a time, and once more for whatever was asked while it went on.
  stale = true;
  syncing ??= readTabs().finally(() => {
    syncing = null;
  });
  return syncing;
}
/** What is being read now may still have a tab that is closed, so it is read once more. */
export const tabClosed = () => {
  if (syncing) stale = true;
};
async function readTabs(): Promise<void> {
  while (stale) {
    stale = false;
    const here = workspace();
    if (!here) return;
    const known = untrack(() => tabs.map((t) => t.id).join(" "));
    const [all, groups, pages] = await Promise.all([
      call("tab_list", { workspaceId: here.id }),
      call("tab_group_list", { workspaceId: here.id }),
      call("window_pages"),
    ]);
    if (workspace()?.id !== here.id) return;
    // A tab that was opened or closed here meanwhile is not in what was read.
    if (untrack(() => tabs.map((t) => t.id).join(" ")) !== known) stale = true;
    if (!stale)
      takeTabs(
        all.filter((t) => !closingTabs.has(t.id)),
        groups,
        pages,
      );
  }
}
function takeTabs(mine: Tab[], groups: TabGroup[], pages: TabRuntime[]): void {
  batch(() => {
    const before = tabs.map((t) => t.id);
    setTabGroups(reconcile(groups ?? []));
    setTabs(reconcile(mine));
    const has = (id: string | null) => mine.some((t) => t.id === id);
    const known = (id: string) => has(id) || id === previewTabId();
    // One that is not here any more is another window's to tell of.
    setRuntime(
      produce((all) => {
        for (const id of Object.keys(all)) if (!known(id)) Reflect.deleteProperty(all, id);
      }),
    );
    for (const page of pages) if (known(page.id)) setRuntime(page.id, reconcile(page));
    const next = { active: session.activeTabId, split: session.splitTabId };
    if (!has(next.split)) next.split = null;
    if (!has(next.active)) {
      // As after closing it: the one beside it, or else its neighbour in the list.
      const at = before.indexOf(next.active ?? "");
      const near = [...before.slice(at + 1), ...before.slice(0, Math.max(0, at)).reverse()];
      next.active = next.split ?? near.find((id) => has(id)) ?? latestOf(mine);
      next.split = null;
    }
    if (next.active === session.activeTabId && next.split === session.splitTabId) return;
    setSession({ activeTabId: next.active, splitTabId: next.split });
    saveSession();
  });
}

/** Takes a mode in again that another window had, as that window has saved it. */
export async function takeBack(mode: Layout): Promise<void> {
  const here = workspace();
  if (!here) return;
  // What waits to be saved knows this mode only as it was when it left.
  clearTimeout(timer);
  pending = null;
  await writing.catch(() => {});
  const saved = await call("session_load", { workspaceId: here.id });
  if (workspace()?.id !== here.id || isAway(mode)) return;
  setSession(partOf(mode, normalizeSession(saved), unwrap(session)));
  saveSession();
}

export function closeWorkspace(): Promise<void> {
  return change(async () => {
    await flushSession();
    await call("browser_hide_all");
    setWorkspace(null);
  });
}
