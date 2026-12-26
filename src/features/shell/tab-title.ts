import { runtime } from "../../lib/app-state";
import type { Tab } from "../../lib/contracts";
import { NEW_TAB, siteName } from "./sites";

export const tabTitle = (tab: Tab) => {
  const live = runtime[tab.id];
  const url = live?.url ?? tab.url;
  if (url === NEW_TAB) return "New tab";
  // A failed page or safety warning would otherwise show the engine's own title.
  if (live?.error || live?.warning) return siteName(url);
  return live?.title || tab.title || siteName(url);
};
