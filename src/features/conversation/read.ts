import { workspace } from "../../lib/app-state";
import { AppError, call } from "../../lib/ipc";
import { addCapture, focusComposer, setNotice } from "./state";

/** Reads a tab because the person asked to, and adds what was read to the message. */
export async function readPage(tabId: string, scope: "page" | "selection"): Promise<boolean> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return false;
  setNotice(null);
  try {
    const capture = await call("browser_read", { workspaceId, id: tabId, scope });
    // The project may have changed while the page was being read.
    if (workspace()?.id !== workspaceId) return false;
    if (!capture) {
      setNotice("Nothing is selected on the page. Select a passage, or add the whole page.");
      return false;
    }
    return addCapture(capture);
  } catch (e) {
    setNotice(e instanceof AppError ? e.message : "The page could not be read. Try again.");
    return false;
  } finally {
    focusComposer();
  }
}

/** The selection when there is one. Never falls back to the whole page by itself. */
export async function readSelection(tabId: string): Promise<boolean> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return false;
  try {
    const capture = await call("browser_read", { workspaceId, id: tabId, scope: "selection" });
    return !!capture && workspace()?.id === workspaceId && addCapture(capture);
  } catch {
    return false;
  }
}
