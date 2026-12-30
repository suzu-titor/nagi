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

/** After this long the person is asked, instead of waiting for a disk that may never answer. */
const PATIENCE = 8000;
const inTime = (work: Promise<unknown>) =>
  Promise.race([
    work.then(() => true),
    new Promise<false>((late) => setTimeout(() => late(false), PATIENCE)),
  ]);

/**
 * Saves everything and closes. Tabs in a window of their own are closed with it unless they are
 * to be kept. Returns how many pages could not be saved, and then the window stays.
 */
export async function goAway(keep: boolean, attempt?: number): Promise<number> {
  // Until this is said, a window counts as one that hangs, and goes without having saved.
  if (attempt !== undefined) void call("window_saving", { attempt }).catch(() => {});
  if (tabsOnly()) {
    if (!keep) {
      for (const { id } of [...tabs]) await call("tab_close", { id }).catch(() => {});
    }
  } else {
    const saved = await inTime(
      Promise.allSettled([flushAll(), flushSession(), isAway("build") ? null : endPreview()]),
    );
    const left = Math.max(unsavedPages() + unkeptNotes(), saved ? 0 : 1);
    if (left > 0) {
      await call("window_leave", { stay: true, attempt });
      return left;
    }
  }
  await call("window_leave", { stay: false, attempt });
  return 0;
}
