import { workspace } from "../../lib/app-state";
import { AppError, call } from "../../lib/ipc";
import { addCapture, currentPlace, focusComposer, setNotice } from "./state";

/** Reads a tab because the person asked to, and adds what was read to the message. */
export async function readPage(tabId: string, scope: "page" | "selection"): Promise<boolean> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return false;
  const here = currentPlace();
  /** The person may have gone to another conversation or project while the page was read. */
  const gone = () => workspace()?.id !== workspaceId || currentPlace() !== here;
  setNotice(null);
  try {
    const capture = await call("browser_read", { workspaceId, id: tabId, scope });
    if (gone()) return false;
    if (!capture) {
      setNotice("Nothing is selected on the page. Select a passage, or add the whole page.", true);
      return false;
    }
    return addCapture(capture);
  } catch (e) {
    if (!gone()) {
      setNotice(e instanceof AppError ? e.message : "The page could not be read. Try again.", true);
    }
    return false;
  } finally {
    if (!gone()) focusComposer();
  }
}

/** The selection when there is one. Never falls back to the whole page by itself. */
export async function readSelection(tabId: string): Promise<boolean> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return false;
  const here = currentPlace();
  try {
    const capture = await call("browser_read", { workspaceId, id: tabId, scope: "selection" });
    if (!capture || workspace()?.id !== workspaceId || currentPlace() !== here) return false;
    return addCapture(capture);
  } catch {
    return false;
  }
}
