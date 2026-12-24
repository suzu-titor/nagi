import { createSignal } from "solid-js";
import { saveSession, session, setSession } from "../../lib/app-state";
import type { BuildTool, RightPanel } from "../../lib/contracts";
import { patchPanels } from "./data";

/** Which single pane a narrow window shows. `tool` is the tool open in Build. */
export type NarrowPane = "tabs" | "document" | "notebook" | "agent" | "tool";

/** Which half of a split browser the toolbar controls. */
export const [focusedSide, setFocusedSide] = createSignal<"main" | "side">("main");
export const [narrowPane, setNarrowPane] = createSignal<NarrowPane>("document");
/** Set when the conversation must be on screen, which only Build's layout can tell. */
export const [talkWanted, setTalkWanted] = createSignal(false);

/** The tab that the toolbar and shortcuts act on. */
export function focusedTabId(): string | null {
  const onSide = session.layout !== "build" && focusedSide() === "side" && session.splitTabId;
  return onSide ? session.splitTabId : session.activeTabId;
}

export function openTool(tool: BuildTool): void {
  setSession("buildTool", tool);
  setNarrowPane("tool");
  saveSession();
}

export function closeTool(): void {
  setSession("buildTool", null);
  setNarrowPane("document");
  saveSession();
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
export function showPanel(panel: Exclude<RightPanel, null>): void {
  patchPanels({ rightPanel: panel });
  setNarrowPane(panel);
}

/** Build has no side panel, so showing the notebook from there moves to Research. */
export function showNotebook(): void {
  if (session.layout === "build") setSession("layout", "research");
  showPanel("notebook");
}

/** A notebook covering the page gives way when the person asks to see a page. */
export function uncoverPage(): void {
  if (!session.notebookFull) return;
  setSession("notebookFull", false);
  saveSession();
}

/** Runs when a project opens. */
export function resetView(): void {
  setFocusedSide("main");
  setNarrowPane("document");
  setTalkWanted(false);
}
