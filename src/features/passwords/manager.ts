/** The password manager someone uses, and its window. */
import { settings } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { attempt } from "../shell/data";
import { keeperChoice } from "./keepers";

/** Its name, or null when Nagi or nobody keeps passwords. */
export function managerName(): string | null {
  const choice = keeperChoice(settings()?.privacy.passwords ?? "none");
  return choice.manager ? choice.name : null;
}

const open = (button?: { right: number; bottom: number }) =>
  void attempt(`Couldn't open ${managerName()}`, () => call("passwords_open", { button }));

export const openManager = () => open();

/** Opens its window below a button, and closes it again. */
export function toggleManager(button: HTMLElement): void {
  const { right, bottom } = button.getBoundingClientRect();
  const pixels = (n: number) => Math.round(n * devicePixelRatio);
  open({ right: pixels(right), bottom: pixels(bottom + 6) });
}
