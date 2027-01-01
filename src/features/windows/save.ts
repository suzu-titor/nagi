/** Saving all there is before a window, or Nagi itself, goes. */
import { flushSession } from "../../lib/app-state";
import { flushAll } from "../../lib/flush";
import { tabsOnly } from "../../lib/windows";
import { unsavedPages } from "../notebook";
import { unkeptNotes } from "../sticky";

/** After this long the person is asked, instead of waiting for a disk that may never answer. */
const PATIENCE = 8000;

/** Returns how many things could not be saved. With none left, what holds them can go. */
export async function saveAll(also: Promise<unknown> | null = null): Promise<number> {
  // Tabs in a window of their own have no session to keep.
  const work = [flushAll(true), tabsOnly() ? null : flushSession()];
  const late = new Promise<null>((done) => setTimeout(() => done(null), PATIENCE));
  const results = await Promise.race([
    Promise.all([Promise.allSettled(work), Promise.allSettled([also])]),
    late,
  ]);
  const missed = results?.[0].some((r) => r.status === "rejected") ?? true;
  return Math.max(unsavedPages() + unkeptNotes(), missed ? 1 : 0);
}
