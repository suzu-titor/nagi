/** Which versions the person has read about, and whether the list is on screen. */
import { createSignal } from "solid-js";
import changelog from "../../../CHANGELOG.md?raw";
import { call } from "../../lib/ipc";
import { isMain } from "../../lib/windows";
import { welcoming } from "../welcome/state";
import { compareVersions, readChangelog, type Version } from "./words";

export const versions: Version[] = readChangelog(changelog);

const KEY = "nagi.news.read";
const [shown, setShown] = createSignal<Version[] | null>(null);

export { shown };

export const showAllNews = () => setShown(versions);
export const closeNews = () => setShown(null);

/** What came after the version that was read about last. */
export function unread(read: string | null, now: string, all = versions): Version[] {
  const here = all.filter((v) => compareVersions(v.version, now) <= 0);
  if (read === null) return here.filter((v) => v.version === now);
  return here.filter((v) => compareVersions(v.version, read) > 0);
}

/** Once after an update. Whoever has just installed Nagi has the welcome instead. */
export async function tellNews(): Promise<void> {
  if (!isMain()) return;
  const first = welcoming();
  try {
    const { current } = await call("update_status");
    const read = localStorage.getItem(KEY);
    if (read === current) return;
    localStorage.setItem(KEY, current);
    const news = first ? [] : unread(read, current);
    if (news.length) setShown(news);
  } catch {
    // Settings still has the list.
  }
}
