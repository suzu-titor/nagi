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

export const openManager = () =>
  void attempt(`Couldn't open ${managerName()}`, () => call("passwords_open"));
