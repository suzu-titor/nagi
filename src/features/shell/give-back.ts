import { call } from "../../lib/ipc";
import { modalOpen } from "../../ui";

/**
 * Gives a page the keyboard after something covered it. The page comes back a moment later and
 * can't take the keyboard before that, so this asks again until it has, or until the person has
 * gone somewhere else.
 */
export async function giveBack(id: string): Promise<void> {
  const at = document.activeElement;
  for (const wait of [60, 120, 240, 480]) {
    await new Promise((done) => setTimeout(done, wait));
    if (modalOpen() || document.activeElement !== at || !document.hasFocus()) return;
    await call("browser_focus", { id }).catch(() => {});
  }
}
