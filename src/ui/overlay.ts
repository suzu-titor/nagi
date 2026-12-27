import { createSignal, onCleanup } from "solid-js";
import { setOverlays } from "../lib/app-state";
import type { Hole } from "../lib/commands/system";
import { call } from "../lib/ipc";

const [modals, setModals] = createSignal(0);

/** True while a dialog or the command palette has the keyboard. */
export const modalOpen = () => modals() > 0;

const [pageStill, setPageStill] = createSignal<{ id: string; src: string } | null>(null);

/**
 * A picture already taken of a page, for the pane to show while a menu lies over it,
 * so that the menu does not wait for a second one.
 */
export { pageStill, setPageStill };

/** The pages that are changing places with their pictures. */
let stepping = 0;

/**
 * What floats waits, unseen, until the page has made room, so that it never shows behind the
 * page first. Never for long: a page that does not answer is no reason to hide a menu.
 */
export function stepAside(): () => void {
  const root = document.documentElement;
  stepping += 1;
  root.toggleAttribute("data-stepping", true);
  let over = false;
  const done = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    stepping -= 1;
    if (stepping === 0) root.removeAttribute("data-stepping");
  };
  const timer = setTimeout(done, 400);
  return done;
}

/**
 * Cuts an opening out of every native page, so that something small can lie over them while
 * they go on. Null closes it again. The sticky note and the note on a part of a page have openings of
 * their own beside this one.
 */
export async function cutPages(hole: Hole | null, of?: "note" | "pick"): Promise<void> {
  await call("frame_hole", of ? { hole, of } : { hole }).catch(() => {});
}

/**
 * Native pages always draw above HTML, so anything that can cover the document
 * must call this while it is on screen. The count drops when the owner is
 * disposed, whether it closed normally or was unmounted.
 */
export function holdOverlay(options: { modal?: boolean } = {}): void {
  setOverlays((n) => n + 1);
  if (options.modal) setModals((n) => n + 1);
  onCleanup(() => {
    setOverlays((n) => Math.max(0, n - 1));
    if (options.modal) setModals((n) => Math.max(0, n - 1));
  });
}
