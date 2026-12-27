/** Bringing Browse, Research or Build back into the main window. */
import type { Layout } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { say } from "../../lib/windows";

/** The mode the person has just asked back, which is then shown. */
let wanted: { mode: Layout; at: number } | null = null;
/** Longer than a window takes to save and close. */
const SOON = 8_000;

/** It is on its way back, so the main window should show it. */
export const awaitMode = (mode: Layout): void => {
  wanted = { mode, at: Date.now() };
};
export function wasWanted(mode: Layout): boolean {
  const yes = wanted?.mode === mode && Date.now() - wanted.at < SOON;
  if (yes) wanted = null;
  return yes;
}
export function bringBack(mode: Layout): void {
  awaitMode(mode);
  say({ kind: "coming-home", mode });
  void call("window_bring_back", { mode }).catch(() => {});
}
