import { saveSession, session, setSession, tabs } from "../../lib/app-state";
import type { Layout } from "../../lib/contracts";
import { previewFrom } from "../build";
import { suitMode } from "../conversation";
import type { ShellActions } from "./types";
import { openTool, setFocusedSide, setNarrowPane, showTalk, uncoverPage } from "./view";

export function goToLayout(layout: Layout): void {
  setSession("layout", layout);
  suitMode();
  setNarrowPane("document");
  saveSession();
}

/**
 * Brings a page into view in whatever layout is open: Browse and Research show
 * it beside what is already there, Build opens its Browser tool. A null url
 * means the tab is already open.
 */
export async function showPage(
  url: string | null,
  tabId: string | null,
  actions: Pick<ShellActions, "newTab" | "selectTab">,
): Promise<void> {
  const building = session.layout === "build";
  if (building) openTool("browser");
  else {
    uncoverPage();
    setNarrowPane("document");
  }
  if (url !== null) {
    setFocusedSide("main");
    await actions.newTab(url);
    return;
  }
  if (!tabs.some((t) => t.id === tabId)) return;
  if (!building && tabId === session.splitTabId) setFocusedSide("side");
  else if (tabId !== session.activeTabId) await actions.selectTab(tabId as string);
}

/** Continues in Build with the message box ready. Nothing is sent or started. */
export function goToBuild(focusComposer: () => void): void {
  if (session.layout !== "build") goToLayout("build");
  showTalk();
  focusComposer();
}

/** Shows a run's proposed files in Build's preview. The preview says what it shows. */
export function previewProposal(runId: string): void {
  if (session.layout !== "build") goToLayout("build");
  openTool("preview");
  void previewFrom(runId);
}
