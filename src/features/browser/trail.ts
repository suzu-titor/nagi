/** The pages a tab has been to, and what the browser itself can do with a page. */

import { tabs } from "../../lib/app-state";
import type { Tab } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { isWindows } from "../../lib/platform";
import { type MenuItem, openMenu } from "../../ui";
import { attempt } from "../shell/data";
import type { PageTool } from "../shell/shortcuts";
import { NEW_TAB, siteName } from "../shell/sites";
import { closeTab, openFrom } from "./tab-actions";

const MOST = 15;

/** Earlier or later pages of a tab, the nearest first, under the button that goes there. */
export async function openTrail(at: MouseEvent, id: string, way: "back" | "forward") {
  if (!isWindows()) return;
  at.preventDefault();
  at.stopPropagation();
  const button = at.currentTarget as HTMLElement;
  const trail = await call("browser_trail", { id }).catch(() => null);
  if (!trail) return;
  const pages =
    way === "back" ? trail.pages.slice(0, trail.at).reverse() : trail.pages.slice(trail.at + 1);
  const items = pages
    // The empty page every tab begins with is nowhere to go.
    .filter((page) => page.url !== "about:blank")
    .slice(0, MOST)
    .map(
      (page): MenuItem => ({
        label: page.title || siteName(page.url) || page.url,
        onSelect: () =>
          void attempt("Couldn't go to that page", () =>
            call("browser_go_to", { id, entry: page.entry }),
          ),
      }),
    );
  if (items.length) openMenu(button, way === "back" ? "Earlier pages" : "Later pages", items);
}

export const pageTool = (id: string, tool: PageTool) =>
  void attempt("The page didn't respond", () => call("browser_tool", { id, tool }));

export const paperItems = (id: string): MenuItem[] => (isWindows() ? paper(id) : []);
const paper = (id: string): MenuItem[] => [
  { label: "Print…", hint: "Ctrl+P", onSelect: () => pageTool(id, "print") },
  { label: "Save page as…", hint: "Ctrl+S", onSelect: () => pageTool(id, "save") },
  { label: "Developer tools", hint: "F12", onSelect: () => pageTool(id, "inspect") },
];

export const duplicateItem = (tab: Tab): MenuItem => ({
  label: "Duplicate tab",
  icon: "copy",
  disabled: tab.url === NEW_TAB,
  onSelect: () => void attempt("Couldn't duplicate that tab", () => openFrom(tab.id, tab.url)),
});

/** Closes many at once. Pinned tabs stay, and each can be opened again. */
const closeAll = async (all: readonly Tab[]) => {
  for (const { id } of all) if (tabs.some((t) => t.id === id)) await closeTab(id);
};
const closing = (label: string, all: readonly Tab[]): MenuItem => ({
  label,
  disabled: !all.length,
  onSelect: () => void attempt("Couldn't close those tabs", () => closeAll(all)),
});

/** `sorted` is the list as it is on screen, and `after` what comes after a tab there. */
export function closeItems(tab: Tab, sorted: readonly Tab[], after: string): MenuItem[] {
  const loose = sorted.filter((t) => !t.pinned && t.id !== tab.id);
  const at = sorted.findIndex((t) => t.id === tab.id);
  return [
    closing("Close other tabs", loose),
    closing(
      after,
      loose.filter((t) => sorted.indexOf(t) > at),
    ),
  ];
}
