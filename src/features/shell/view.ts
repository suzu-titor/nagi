import { createSignal } from "solid-js";
import { saveSession, session, setSession, settings, workspace } from "../../lib/app-state";
import type { BuildTool, Layout, RightPanel } from "../../lib/contracts";
import { FRAME, type Frame, type Side, sidebarSide } from "../../lib/prefs/frame";
import { elsewhere, isAway, tabsOnly } from "../../lib/windows";
import { apps, closePanel, dockWidth, panel } from "../apps/state";
import { newBuild } from "../t3/state";
import { patchPanels } from "./data";
import { type PanelName, panelsOpen, withPanel } from "./panels";
import { closeRightPanel, openToolTab, resetBuildFrames } from "./tools";

/** Which single pane a narrow window shows. `tool` is the tool open in Build. */
export type NarrowPane = "tabs" | "document" | "notebook" | "agent" | "tool";

/** Whether both halves of a split are on screen. Without the room for them there is one page. */
export const [splitSeen, setSplitSeen] = createSignal(false);
/** Which half of a split browser the toolbar controls. */
export const [focusedSide, setFocusedSide] = createSignal<"main" | "side">("main");
export const [narrowPane, setNarrowPane] = createSignal<NarrowPane>("document");
/** How the person has arranged the window. One that has only tabs is a strip and the page. */
export const arrangement = (): Frame => {
  const frame = settings()?.frame ?? FRAME;
  return tabsOnly() ? { ...frame, tabs: "top", compact: false, toolbar: [] } : frame;
};

/**
 * Whether a compact sidebar is out, and what brought it: a pointer that leaves takes it
 * back, keys or a button keep it until it is dismissed.
 */
export const [peek, setPeek] = createSignal<"pointer" | "keys" | null>(null);

/**
 * Whether Build has its list out from the start, because the sidebar was out in the mode before.
 * Null once that has been done: from there on the list follows the pointer by itself.
 */
export const [listOut, setListOut] = createSignal<boolean | null>(null);
/** Whether the list was out when Build was left, as it is in the picture kept of it then. */
let leftOut = false;
export const pictureFits = () => !arrangement().compact || leftOut === (listOut() ?? false);

/** Another mode takes the place of this one. A sidebar that is out stays out. */
export function carrySidebar(to: Layout): void {
  const out = arrangement().compact && peek() !== null;
  if (session.layout === "build") leftOut = out;
  if (to === "build") setListOut(out);
}

/** Set when the conversation must be on screen, which only Build's layout can tell. */
export const [talkWanted, setTalkWanted] = createSignal(false);

/** Research shows its own work where the page would be. */
export const studying = () => session.layout === "research" && session.research.view !== "page";
export const atHome = () => studying() && session.research.id === null;
/** The home of Research has room of its own, so a panel beside it is opened for now only. */
const [home, setHome] = createSignal<{ rightPanel: RightPanel; otherPanel: RightPanel }>({
  rightPanel: null,
  otherPanel: null,
});
/** Which side of the page each panel is on. */
export const panelSides = () => ({ agent: arrangement().ask, notebook: arrangement().notebook });
/**
 * The panels beside the page, the one opened last first. The notebook is only ever open in one
 * window, and that is the one with Research.
 */
export function openPanels(): PanelName[] {
  if (tabsOnly()) return [];
  const { rightPanel, otherPanel } = atHome() ? home() : session.panels[session.layout];
  const open = panelsOpen(rightPanel, otherPanel, panelSides());
  return isAway("research") ? open.filter((p) => p !== "notebook") : open;
}
/** Opens or closes one panel. On the same side as the other, it takes its place. */
export function setPanelOpen(name: PanelName, open: boolean): void {
  const [rightPanel = null, otherPanel = null] = withPanel(openPanels(), name, open, panelSides());
  if (atHome()) setHome({ rightPanel, otherPanel });
  else patchPanels({ rightPanel, otherPanel });
}
export function closePanels(): void {
  const closed = { rightPanel: null, otherPanel: null };
  if (atHome()) setHome(closed);
  else patchPanels(closed);
}

/** Below this there is no room for a page next to Build, and it is shown in Browse instead. */
const ROOM_BESIDE = 980;
const [across, setAcross] = createSignal(innerWidth);
addEventListener("resize", () => setAcross(innerWidth));

/** The tabs are the ones of Browse, so where Browse has a window of its own the page is there. */
const fits = (dock: number) =>
  newBuild() && across() - dock >= ROOM_BESIDE && !isAway("browse") && !tabsOnly();
/** Whether there is room once an open app has given way. */
export const fitsBeside = () => fits(dockWidth(across(), false));
/** What the bar has beside the rail of apps. An open app stands under it and takes nothing of it. */
export const barRoom = () => across() - dockWidth(across(), false);
/** Whether the page in use is on screen next to Build. */
export const pageBeside = () =>
  session.layout === "build" && session.buildTool === "browser" && fits(dockWidth(across()));
/** Whether an app, its rail or the page next to Build stands on that side of Build. */
export const standsAt = (at: Side) =>
  (apps().shown && arrangement().apps === at && (!apps().autoHide || panel() !== null)) ||
  (pageBeside() && sidebarSide(arrangement()) !== at);
/** Brings the page in use next to Build. False when there is no place for it. */
export function showBeside(): boolean {
  if (session.layout !== "build" || !fitsBeside()) return false;
  if (!fits(dockWidth(across()))) closePanel();
  if (session.buildTool !== "browser") {
    setSession("buildTool", "browser");
    saveSession();
  }
  return true;
}
export function closeBeside(): void {
  setSession("buildTool", null);
  saveSession();
}

/** The tab that the toolbar and shortcuts act on. */
export function focusedTabId(): string | null {
  if (studying() || (session.layout === "build" && newBuild() && !pageBeside())) return null;
  const onSide = session.layout !== "build" && focusedSide() === "side" && session.splitTabId;
  return onSide ? session.splitTabId : session.activeTabId;
}

export function openTool(tool: BuildTool): void {
  openToolTab(tool);
  setNarrowPane("tool");
}

export function closeTool(): void {
  closeRightPanel();
  setNarrowPane("document");
}

export function toggleTool(tool: BuildTool): void {
  if (session.buildTool === tool) closeTool();
  else openTool(tool);
}

/** Brings Build's conversation forward, over a tool that has taken the whole window. */
export function showTalk(): void {
  setNarrowPane("document");
  setTalkWanted(true);
}

/** Opens a side panel in Browse or Research, at any window width. */
export function showPanel(panel: PanelName): void {
  if (panel === "notebook" && isAway("research")) {
    showNotebook();
    return;
  }
  setPanelOpen(panel, true);
  setNarrowPane(panel);
}

/**
 * Build has no side panel, so showing the notebook from there moves to Research. Without a page
 * it shows what is open in it, which only the window that has it knows.
 */
export function showNotebook(
  at: { notebookId: string | null; noteId: string | null } | null = null,
): void {
  const { notebookId = null, noteId = null } = at ?? {};
  const workspaceId = workspace()?.id;
  if (elsewhere("research", { kind: "notebook", notebookId, noteId, workspaceId })) return;
  if (at) {
    setSession({ openNotebookId: notebookId, openNoteId: noteId });
    saveSession();
  }
  if (session.layout === "build") setSession("layout", "research");
  showPanel("notebook");
}

/** A notebook covering the page, or Research, gives way when the person asks to see a page. */
export function uncoverPage(): void {
  if (!session.notebookFull && !studying()) return;
  if (studying()) setSession("research", "view", "page");
  setSession("notebookFull", false);
  saveSession();
}

/** Runs when a project opens. */
export function resetView(): void {
  setPeek(null);
  setFocusedSide("main");
  setNarrowPane("document");
  setTalkWanted(false);
  setHome({ rightPanel: null, otherPanel: null });
  resetBuildFrames();
}
