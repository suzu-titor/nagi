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
