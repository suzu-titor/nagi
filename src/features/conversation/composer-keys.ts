/** Keys that reach what stands in Build's message box, wherever the keyboard is. */
import { choose, chosenEffort, chosenModel, chosenProvider, effortsOf } from "./state";

export type ComposerKey =
  "model" | "effort" | "effort-less" | "effort-more" | "permissions" | "workspace";

/** The button for each, and what to go to in the sheet it opens. */
const BUTTON = {
  model: ["model"],
  effort: ["model", '.bc-efforts [aria-pressed="true"]'],
  permissions: ["permissions"],
  workspace: ["place"],
} as const;

/** Returns false when there is nothing of that kind to choose now. */
export function composerKey(key: ComposerKey): boolean {
  if (key === "effort-less" || key === "effort-more") {
    const efforts = effortsOf(chosenProvider(), chosenModel());
    if (!efforts.length) return false;
    const now = chosenEffort();
    // The assistant's own default stands in the middle of what it offers.
    const at = now ? efforts.indexOf(now) : Math.floor((efforts.length - 1) / 2);
    const next = efforts[at + (key === "effort-more" ? 1 : -1)];
    if (next) choose({ effort: next });
    return true;
  }
  const [name, inside] = BUTTON[key];
  const button = [...document.querySelectorAll<HTMLElement>(`[data-shortcut="${name}"]`)].find(
    (el) => !el.closest("[hidden]"),
  );
  if (!button || button.matches(":disabled")) return false;
  button.click();
  // The sheet puts the keyboard on its own first choice, and this comes after that.
  if (inside) setTimeout(() => document.querySelector<HTMLElement>(inside)?.focus());
  return true;
}
