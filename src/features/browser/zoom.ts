import { runtime, settings } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { attempt } from "../shell/data";
import { pageInSight } from "./on-screen";

export type ZoomStep = "in" | "out" | "reset";

/** Returns false when no page can be seen that it could be about. */
export function zoomPage(step: ZoomStep, tab: string | null | undefined): boolean {
  const id = pageInSight(tab);
  if (!id) return false;
  void attempt("Couldn't change the size of this page", () => call("browser_zoom", { id, step }));
  return true;
}

/** The size of a page as people read it, such as "125%". */
export const zoomOf = (id: string | null | undefined) =>
  `${Math.round(((id && runtime[id]?.zoom) || 1) * 100)}%`;

/** That size, if it is not what every page has unless told otherwise. */
export function zoomed(id: string | null | undefined): string | undefined {
  const now = id && runtime[id]?.zoom;
  if (!now) return undefined;
  return Math.round(now * 100) === (settings()?.pages.zoom ?? 100) ? undefined : zoomOf(id);
}
