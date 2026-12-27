import { batch, createSignal } from "solid-js";
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import { saveSession, session, setSession } from "../../lib/app-state";
import type { BuildTool, KeptFrame } from "../../lib/contracts";
import { MAX_FRAMES } from "../../lib/session";
import type { IconName } from "../../ui";

export interface ToolDef {
  value: BuildTool;
  label: string;
  icon: IconName;
  /** Single-letter shortcut shown in the empty right panel surface picker. */
  key: string;
}

/** What can open in Build's right panel, in T3's order. */
export const TOOLS: ToolDef[] = [
  { value: "browser", label: "Browser", icon: "browse", key: "B" },
  { value: "terminal", label: "Terminal", icon: "terminal", key: "T" },
  { value: "files", label: "Files", icon: "folder", key: "F" },
  { value: "changes", label: "Changes", icon: "changes", key: "D" },
  { value: "editor", label: "Editor", icon: "file", key: "E" },
  { value: "preview", label: "Preview", icon: "preview", key: "P" },
  { value: "side", label: "Side chat", icon: "ask", key: "S" },
];

export const toolLabel = (tool: BuildTool) => TOOLS.find((t) => t.value === tool)?.label ?? tool;
export const toolDef = (tool: BuildTool) => TOOLS.find((t) => t.value === tool);

export interface ToolTab {
  id: string;
  tool: BuildTool;
}

export interface ThreadFrame {
  panelOpen: boolean;
  tabs: ToolTab[];
  activeTabId: string | null;
  /** Optional second tab shown side-by-side inside the right panel (two tools at once). */
  splitTabId: string | null;
  maximized: boolean;
  terminalOpen: boolean;
  detailsOpen: boolean;
  closed: ToolTab[];
}

const DRAFT_KEY = "__draft__";
let nextTab = 1;
const makeTab = (tool: BuildTool): ToolTab => ({ id: `tab-${nextTab++}`, tool });

function blankFrame(initialTool: BuildTool | null = null): ThreadFrame {
  const first = initialTool ? makeTab(initialTool) : null;
  return {
    panelOpen: !!first,
    tabs: first ? [first] : [],
    activeTabId: first?.id ?? null,
    splitTabId: null,
    maximized: false,
    terminalOpen: false,
    detailsOpen: false,
    closed: [],
  };
}

/** As the session keeps it: without what was closed, and with places for ids. */
function kept(f: ThreadFrame): KeptFrame {
  const at = (id: string | null) => {
    const found = f.tabs.findIndex((t) => t.id === id);
    return found < 0 ? null : found;
  };
  return {
    ...{ tools: f.tabs.map((t) => t.tool), active: at(f.activeTabId), split: at(f.splitTabId) },
    ...{ panel: f.panelOpen, maximized: f.maximized },
    ...{ terminal: f.terminalOpen, details: f.detailsOpen },
  };
}

function brought(back: KeptFrame): ThreadFrame {
  const tabs = back.tools.map(makeTab);
  const id = (n: number | null) => (n === null ? null : (tabs[n]?.id ?? null));
  return {
    ...{ tabs, activeTabId: id(back.active), splitTabId: id(back.split), closed: [] },
    ...{ panelOpen: back.panel, maximized: back.maximized },
    ...{ terminalOpen: back.terminal, detailsOpen: back.details },
  };
}

/** Keeps it for the next start, and for Build's own window. */
function keep(key: string, frame: ThreadFrame): void {
  const at = key === DRAFT_KEY ? "" : key;
  const others = Object.keys(session.buildFrames).filter((k) => k !== at);
  batch(() => {
    for (const old of others.slice(0, Math.max(0, others.length - MAX_FRAMES + 1))) {
      setSession("buildFrames", old, undefined as unknown as KeptFrame);
    }
    setSession("buildFrames", at, kept(frame));
  });
  saveSession();
}

const [frames, setFrames] = createStore<Record<string, ThreadFrame>>({});
const [currentKey, setCurrentKey] = createSignal(DRAFT_KEY);

/** Overlays owned by Build's frame. */
export const [goToFileOpen, setGoToFileOpen] = createSignal(false);
export const [searchFilesOpen, setSearchFilesOpen] = createSignal(false);
export const [scriptsOpen, setScriptsOpen] = createSignal(false);
/** Local dev-server URLs spotted in terminals/scripts for the active workspace. */
export const [devServers, setDevServers] = createSignal<{ id: string; url: string }[]>([]);
/** Pending script launch requested from DetailsCard or Scripts dialog. */
export const [pendingScript, setPendingScript] = createSignal<{
  name: string;
  command: string;
  url: string | null;
  nonce: number;
} | null>(null);
/** Trigger for focusing the branch switcher from Ctrl+Shift+G. */
export const [branchTick, setBranchTick] = createSignal(0);

export function addDevServer(id: string, url: string): void {
  setDevServers((prev) => (prev.some((s) => s.url === url) ? prev : [...prev, { id, url }]));
}

export function removeDevServersFor(id: string): void {
  setDevServers((prev) => prev.filter((s) => s.id !== id));
}

export function clearDevServers(): void {
  setDevServers([]);
}

export function runProjectScript(script: {
  name: string;
  command: string;
  url: string | null;
}): void {
  openTerminalDrawer();
  setPendingScript({ ...script, nonce: Date.now() + Math.random() });
}

function ensureFrame(key: string): ThreadFrame {
  if (!frames[key]) {
    setFrames(key, blankFrame(null));
  }
  return frames[key] as ThreadFrame;
}

export function frameOf(): ThreadFrame {
  const key = currentKey();
  return frames[key] ?? blankFrame(session.buildTool);
}

function syncSessionTool(): void {
  const f = frameOf();
  const active = f.panelOpen ? (f.tabs.find((t) => t.id === f.activeTabId)?.tool ?? null) : null;
  if (session.buildTool !== active) {
    setSession("buildTool", active);
    saveSession();
  }
}

/**
 * Switches per-conversation panel state when another conversation opens. One that was only now
 * begun keeps what stood open while its first words were written.
 */
export function selectFrameForThread(threadId: string | null, begun = false): void {
  const before = currentKey() === DRAFT_KEY && threadId && begun ? frames[DRAFT_KEY] : undefined;
  const key = threadId ?? DRAFT_KEY;
  const first = Object.keys(frames).length === 0;
  setCurrentKey(key);
  if (!frames[key]) {
    const back = session.buildFrames[threadId ?? ""];
    if (before && !back) {
      setFrames({ [key]: unwrap(before), [DRAFT_KEY]: blankFrame() });
      keep(key, frameOf());
    } else {
      setFrames(key, back ? brought(back) : blankFrame(first ? session.buildTool : null));
    }
  }
  syncSessionTool();
}

/** After Build's own window is gone: what it left in the session counts, not what this one knew. */
export function rereadBuildFrames(): void {
  const key = currentKey();
  setFrames(reconcile({}));
  selectFrameForThread(key === DRAFT_KEY ? null : key);
}

/** Resets all in-memory per-thread frames when changing workspaces. */
export function resetBuildFrames(): void {
  setFrames(reconcile({}));
  setCurrentKey(DRAFT_KEY);
  setGoToFileOpen(false);
  setSearchFilesOpen(false);
  setScriptsOpen(false);
  clearDevServers();
}

function updateFrame(fn: (f: ThreadFrame) => void): void {
  const key = currentKey();
  ensureFrame(key);
  setFrames(key, produce(fn));
  keep(key, frameOf());
  syncSessionTool();
}

export function activeToolTab(): ToolTab | null {
  const f = frameOf();
  if (!f.panelOpen) return null;
  return f.tabs.find((t) => t.id === f.activeTabId) ?? null;
}

export function splitToolTab(): ToolTab | null {
  const f = frameOf();
  if (!f.panelOpen || !f.splitTabId) return null;
  return f.tabs.find((t) => t.id === f.splitTabId && t.id !== f.activeTabId) ?? null;
}

export function openToolTab(tool: BuildTool, opts?: { fresh?: boolean; beside?: boolean }): void {
  updateFrame((f) => {
    f.panelOpen = true;
    const existing = !opts?.fresh ? f.tabs.find((t) => t.tool === tool) : undefined;
    const tab = existing ?? makeTab(tool);
    if (!existing) f.tabs.push(tab);
    if (opts?.beside && f.activeTabId && f.activeTabId !== tab.id) {
      f.splitTabId = tab.id;
    } else {
      if (f.splitTabId === tab.id) f.splitTabId = null;
      f.activeTabId = tab.id;
    }
  });
}

export function selectToolTab(id: string): void {
  updateFrame((f) => {
    if (!f.tabs.some((t) => t.id === id)) return;
    f.panelOpen = true;
    if (f.splitTabId === id) f.splitTabId = f.activeTabId;
    f.activeTabId = id;
  });
}

export function closeToolTab(id: string): void {
  updateFrame((f) => {
    const idx = f.tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const [removed] = f.tabs.splice(idx, 1);
    if (removed) f.closed.push(removed);
    if (f.closed.length > 20) f.closed.shift();
    if (f.splitTabId === id) f.splitTabId = null;
    if (f.activeTabId === id) {
      f.activeTabId = f.tabs[Math.min(idx, f.tabs.length - 1)]?.id ?? null;
      if (f.splitTabId === f.activeTabId) f.splitTabId = null;
    }
  });
}

export function reopenToolTab(): boolean {
  const f = frameOf();
  if (f.closed.length === 0) return false;
  updateFrame((draft) => {
    const last = draft.closed.pop();
    if (!last) return;
    draft.panelOpen = true;
    draft.tabs.push(last);
    draft.activeTabId = last.id;
  });
  return true;
}

export function toggleSplitWith(toolOrTabId: BuildTool | string): void {
  updateFrame((f) => {
    const byId = f.tabs.find((t) => t.id === toolOrTabId);
    if (byId) {
      if (f.splitTabId === byId.id) {
        f.splitTabId = null;
      } else if (f.activeTabId !== byId.id) {
        f.splitTabId = byId.id;
      }
      return;
    }
    const tool = toolOrTabId as BuildTool;
    const existing = f.tabs.find((t) => t.tool === tool && t.id !== f.activeTabId);
    const tab = existing ?? makeTab(tool);
    if (!existing) f.tabs.push(tab);
    f.panelOpen = true;
    if (!f.activeTabId) f.activeTabId = tab.id;
    else f.splitTabId = f.splitTabId === tab.id ? null : tab.id;
  });
}

export function closeSplitTab(): void {
  updateFrame((f) => {
    f.splitTabId = null;
  });
}

export function openRightPanel(): void {
  updateFrame((f) => {
    f.panelOpen = true;
  });
}

export function closeRightPanel(): void {
  updateFrame((f) => {
    f.panelOpen = false;
    f.maximized = false;
  });
}

export function toggleRightPanel(): void {
  updateFrame((f) => {
    f.panelOpen = !f.panelOpen;
    if (!f.panelOpen) f.maximized = false;
  });
}

export function toggleMaximizePanel(): void {
  updateFrame((f) => {
    if (!f.panelOpen) {
      f.panelOpen = true;
      f.maximized = true;
    } else {
      f.maximized = !f.maximized;
    }
  });
}

export function openTerminalDrawer(): void {
  updateFrame((f) => {
    f.terminalOpen = true;
  });
}

export function closeTerminalDrawer(): void {
  updateFrame((f) => {
    f.terminalOpen = false;
  });
}

export function toggleTerminalDrawer(): void {
  updateFrame((f) => {
    f.terminalOpen = !f.terminalOpen;
  });
}

export function toggleDetailsCard(): void {
  updateFrame((f) => {
    f.detailsOpen = !f.detailsOpen;
  });
}

export function setDetailsCardOpen(open: boolean): void {
  updateFrame((f) => {
    f.detailsOpen = open;
  });
}
