import { runtime } from "../../lib/app-state";
import type { Tab } from "../../lib/contracts";
import { NEW_TAB, siteName } from "./sites";

export const tabTitle = (tab: Tab) => {
  const live = runtime[tab.id];
  const url = live?.url ?? tab.url;
  if (url === NEW_TAB) return "New tab";
  // A failed page would otherwise show the engine's own error title.
  if (live?.error) return siteName(url);
  return live?.title || tab.title || siteName(url);
};
