/** Closing a window that is not the main one: it saves what it has, and that is all it loses. */
import { tabs } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { isAway, tabsOnly } from "../../lib/windows";
import { endPreview } from "../build";
import { saveAll } from "./save";

/** Closes the window as it is. */
export const goNow = () => call("window_leave", { stay: false });

/**
 * Saves everything and closes. Tabs in a window of their own are closed with it unless they are
 * to be kept. Returns how many things could not be saved, and then the window stays.
 */
export async function goAway(keep: boolean, attempt?: number): Promise<number> {
  // Until this is said, a window counts as one that hangs, and goes without having saved.
  if (attempt !== undefined) void call("window_saving", { attempt }).catch(() => {});
  const left = await saveAll(tabsOnly() || isAway("build") ? null : endPreview());
  if (left > 0) {
    await call("window_leave", { stay: true, attempt });
    return left;
  }
  if (tabsOnly() && !keep) {
    for (const { id } of [...tabs]) await call("tab_close", { id }).catch(() => {});
  }
  await call("window_leave", { stay: false, attempt });
  return 0;
}
