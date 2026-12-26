import { createSignal } from "solid-js";
import { settings } from "../../lib/app-state";
import { AppError, call } from "../../lib/ipc";
import { DICTATION } from "../../lib/prefs/dictation";
import { showToast } from "../../ui";

export const dictation = () => settings()?.dictation ?? DICTATION;

const [installed, setInstalled] = createSignal(false);

/** Whether the speech model is on this PC, as far as is known. */
export { installed };

/** Asks whether the model is there. */
export async function lookForModel(): Promise<boolean> {
  return setInstalled(await call("dictation_model"));
}

export async function deleteModel(): Promise<void> {
  await call("dictation_delete");
  setInstalled(false);
}

/** Says what went wrong, in the core's words when they are meant for people. */
export function report(error: unknown, otherwise: string): void {
  const plain = error instanceof AppError && error.code !== "internal" && error.code !== "io";
  showToast(plain ? error.message : otherwise, { error: true });
}
