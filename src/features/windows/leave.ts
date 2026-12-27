/** Closing a window that is not the main one: it saves what it has, and that is all it loses. */
import { flushSession, tabs } from "../../lib/app-state";
import { flushAll } from "../../lib/flush";
import { call } from "../../lib/ipc";
import { isAway, tabsOnly } from "../../lib/windows";
import { endPreview } from "../build";
import { unsavedPages } from "../notebook";
import { unkeptNotes } from "../sticky";

/** Closes the window as it is. */
export const goNow = () => call("window_leave", { stay: false });

/**
 * Saves everything and closes. Tabs in a window of their own are closed with it unless they are
 * to be kept. Returns how many pages could not be saved, and then the window stays.
 */
export async function goAway(keep: boolean): Promise<number> {
  if (tabsOnly()) {
    if (!keep) {
      for (const { id } of [...tabs]) await call("tab_close", { id }).catch(() => {});
    }
  } else {
    await Promise.allSettled([flushAll(), flushSession(), isAway("build") ? null : endPreview()]);
    const left = unsavedPages() + unkeptNotes();
    if (left > 0) {
      await call("window_leave", { stay: true });
      return left;
    }
  }
  await goNow();
  return 0;
}
