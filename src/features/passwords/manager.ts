/** The password manager someone uses, and its sheet. */
import { createSignal } from "solid-js";
import { settings } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { keeperChoice } from "./keepers";

/** Its name, or null when Nagi or nobody keeps passwords. */
export function managerName(): string | null {
  const choice = keeperChoice(settings()?.privacy.passwords ?? "none");
  return choice.manager ? choice.name : null;
}

const [anchor, setAnchor] = createSignal<HTMLElement | null>(null);

/** What the open sheet hangs from, or null while it is closed. */
export const managerAnchor = anchor;

/** Under its button. Without one it hangs from the end of the bar, where the button would be. */
export const openManager = () =>
  void setAnchor(
    document.querySelector<HTMLElement>(".pw-button") ??
      document.querySelector<HTMLElement>(".sh-tools[data-end]") ??
      document.body,
  );

export const toggleManager = () => (anchor() ? closeManager() : openManager());

/** The page goes first: it is a window of its own, and would stay behind the leaving sheet. */
export async function closeManager(): Promise<void> {
  if (!anchor()) return;
  await call("passwords_close").catch(() => {});
  setAnchor(null);
}
