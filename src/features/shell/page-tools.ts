import type { MenuItem } from "../../ui";
import { openFind } from "../browser/find";
import { paperItems } from "../browser/trail";
import { zoomed, zoomOf, zoomPage } from "../browser/zoom";
import { keysOf } from "./shortcuts";

/** What the menu can do with the page on screen, if there is one. */
export function pageTools(id: string | null): MenuItem[] {
  if (!id) return [];
  return [
    "separator",
    { label: "Find in page", icon: "search", hint: keysOf("find"), onSelect: () => openFind(id) },
    ...paperItems(id),
    { heading: `Zoom, ${zoomOf(id)}` },
    { label: "Zoom in", hint: keysOf("zoomIn"), onSelect: () => zoomPage("in", id) },
    { label: "Zoom out", hint: keysOf("zoomOut"), onSelect: () => zoomPage("out", id) },
    {
      label: "Reset zoom",
      hint: keysOf("zoomReset"),
      disabled: !zoomed(id),
      onSelect: () => zoomPage("reset", id),
    },
  ];
}
