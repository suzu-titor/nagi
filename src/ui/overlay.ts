import { createSignal, onCleanup } from "solid-js";
import { setOverlays } from "../lib/app-state";

const [modals, setModals] = createSignal(0);

/** True while a dialog or the command palette has the keyboard. */
export const modalOpen = () => modals() > 0;

const [pageStill, setPageStill] = createSignal<{ id: string; src: string } | null>(null);

/**
 * A picture already taken of a page, for the pane to show while a menu lies over it,
 * so that the menu does not wait for a second one.
 */
export { pageStill, setPageStill };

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
