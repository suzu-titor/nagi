import { createSignal } from "solid-js";
import { session } from "../../lib/app-state";

/** What the document area shows in Build. */
export type DocumentView = "browser" | "editor" | "preview";
export type NarrowPane = "tabs" | "document" | "notebook" | "agent" | "review" | "terminal";

/** `side` is the second half when Build is split. */
export const [buildView, setBuildView] = createSignal<{
  main: DocumentView;
  side: DocumentView | null;
}>({ main: "browser", side: null });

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

/** The session has no field for this yet, so start from what was being worked on. */
export function resetView(): void {
  setBuildView({ main: session.activeFile ? "editor" : "browser", side: null });
  setFocusedSide("main");
  setNarrowPane("document");
}
