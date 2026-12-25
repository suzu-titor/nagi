/** App loads the screens themselves, so the first screen does not wait for them. */
import { current } from "./state";

export { showCitedInResearch } from "./cited";

/** The research a page can be added to from anywhere: the one that is open. */
export function collecting(): { title: string; add: (tabId: string) => void } | null {
  const research = current();
  if (!research) return null;
  const { id, title } = research;
  return { title, add: (tabId) => void import("./collect").then((c) => c.addTabs([tabId], id)) };
}
