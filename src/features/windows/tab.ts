/** A tab on its way out of this window, or into it from another one. */
import { onCleanup } from "solid-js";
import { runtime } from "../../lib/app-state";
import type { Tab } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { siteLetter } from "../shell/sites";
import { tabTitle } from "../shell/tab-title";
import { type Carry, carry, over } from "./carry";
import { loaded, type TabLook, tabPicture } from "./picture";

/** Lifts a tab out of its list. Its icon and its page are drawn as soon as they are there. */
export function carryTab(tab: Tab, from: PointerEvent): Carry | null {
  const page = runtime[tab.id];
  const look: TabLook = {
    title: tabTitle(tab),
    letter: siteLetter(page?.url ?? tab.url, tab.title),
    icon: null,
    page: null,
  };
  const first = tabPicture(look);
  if (!first) return null;
  const held = carry({ kind: "tab", id: tab.id }, first, from);
  const better = (more: Partial<TabLook>) => {
    Object.assign(look, more);
    const picture = tabPicture(look);
    if (picture) held.picture(picture);
  };
  void loaded(page?.favicon).then((icon) => icon && better({ icon }));
  if (page?.live) {
    void call("browser_snapshot", { id: tab.id })
      .then(loaded)
      .then((still) => still && better({ page: still }))
      .catch(() => {});
  }
  return held;
}

/** Where a tab from another window is over this one, if one is. */
export function tabOver(): { x: number; y: number } | null {
  const now = over();
  return now?.what.kind === "tab" ? now : null;
}

type Placing = (id: string, at: { x: number; y: number }) => void;
let placing: Placing | null = null;
/** The list on screen, which puts a tab that arrives where it was let go. */
export function arrivals(place: Placing): void {
  placing = place;
  onCleanup(() => {
    if (placing === place) placing = null;
  });
}
/** False when no list is on screen. */
export function place(id: string, at: { x: number; y: number }): boolean {
  placing?.(id, at);
  return placing !== null;
}
