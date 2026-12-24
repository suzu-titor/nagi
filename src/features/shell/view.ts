import { createSignal } from "solid-js";
import { saveSession, session, setSession } from "../../lib/app-state";
import type { DocumentView, SessionState } from "../../lib/contracts";
import { patchPanels } from "./data";

export type { DocumentView };
export type NarrowPane = "tabs" | "document" | "notebook" | "agent" | "review" | "terminal";
type BuildView = SessionState["buildView"];

/** `side` is the second half when Build is split. */
export const buildView = () => session.buildView;
export function setBuildView(change: (now: BuildView) => BuildView): void {
  setSession("buildView", change({ ...session.buildView }));
  saveSession();
}

/** Which half of a split browser the toolbar controls. */
export const [focusedSide, setFocusedSide] = createSignal<"main" | "side">("main");
export const [narrowPane, setNarrowPane] = createSignal<NarrowPane>("document");

/** The tab that the toolbar and shortcuts act on. */
export function focusedTabId(): string | null {
  const onSide = session.layout !== "build" && focusedSide() === "side" && session.splitTabId;
  return onSide ? session.splitTabId : session.activeTabId;
}

/** Shows a view in Build's main half, swapping if the other half already has it.
 * Call this with "editor" when a file is opened. */
export function showBuildView(view: DocumentView): void {
  setBuildView((now) => ({ main: view, side: now.side === view ? now.main : now.side }));
  setNarrowPane("document");
}

/** Opens a side panel, at any window width. */
export function showPanel(panel: "notebook" | "agent" | "review"): void {
  patchPanels({ rightPanel: panel });
  setNarrowPane(panel);
}

/** Runs when a project opens. */
export function resetView(): void {
  setFocusedSide("main");
  setNarrowPane("document");
}
