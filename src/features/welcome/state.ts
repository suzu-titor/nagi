/** Whether the welcome is on screen: on a first start, or because it was asked for again. */
import { createSignal } from "solid-js";
import { settings } from "../../lib/app-state";
import { crossfade } from "../../ui/motion";
import { saveSettings } from "../shell/data";

const [again, setAgain] = createSignal(false);

/** Asked for with a project open, which has to close first. */
export const askedAgain = again;

export const welcoming = () => settings()?.welcomed === false || again();

/** From Settings, for someone who skipped it or wants another look. */
export const showWelcome = () => setAgain(true);

/** Finished or skipped. It is not shown again by itself. */
export async function endWelcome(): Promise<void> {
  const first = settings()?.welcomed === false;
  let saved: Promise<unknown> | undefined;
  crossfade(() => {
    setAgain(false);
    if (first) saved = saveSettings({ welcomed: true });
  });
  await saved;
}
