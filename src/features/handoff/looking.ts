/** What the sheet shows before a research or a build starts, or null while it is closed. */
import { createSignal } from "solid-js";
import type { Chosen } from "./start";

export interface Looking extends Chosen {
  inConversation?: boolean;
  writing?: () => Promise<Chosen>;
  /** Starts it as it was changed, or throws and says why. */
  start: (chosen: Chosen) => Promise<unknown>;
}
export const [looking, setLooking] = createSignal<Looking | null>(null);

/** One that waits while an assistant is signed in to in Build, with what was changed in it. */
let aside: Looking | null = null;
export function putAside(what: Looking): void {
  aside = what;
  setLooking(null);
}
/** Shows it again, unless something else has been opened since. */
export function takeUp(): void {
  const waited = aside;
  aside = null;
  if (waited && !looking()) setLooking(waited);
}
