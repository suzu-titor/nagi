/** Where this window takes what is carried to it from another one. */
import type { Spot } from "../../lib/commands/windows";
import { call } from "../../lib/ipc";

const visible = (el: Element | null | undefined): el is Element => {
  const box = el?.getBoundingClientRect();
  return !!box && box.width > 0 && box.height > 0;
};
const spotOf = (el: Element | undefined): Spot | null => {
  if (!el) return null;
  const { x, y, width, height } = el.getBoundingClientRect();
  const scale = devicePixelRatio;
  return { x: x * scale, y: y * scale, width: width * scale, height: height * scale };
};
const first = (...what: string[]) =>
  what.flatMap((w) => [...document.querySelectorAll(w)]).find(visible);

/** The tabs, or without any on screen the bar with the address, where a tab is just added. */
export const tabsBar = () =>
  first(".sh-strip", ":is(.sb-places, .sb-scroll):has([data-tabs])", ".sh-toolbar");
export const modesBar = () => first("[data-modes]", ".sh-toolbar, .bw-head");

export function reportBars(): void {
  const bars = { tabs: spotOf(tabsBar()), modes: spotOf(modesBar()) };
  void call("window_bars", { bars }).catch(() => {});
}
