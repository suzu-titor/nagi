/**
 * A mode that is taken off the switch in Build's page. That page is not this one: it says once
 * that a mode was lifted, and from then on the real pointer is followed until it lets go.
 */
import type { Layout } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { layoutOf } from "../shell/layouts";
import { type Carry, canLeave, carry } from "./carry";
import { modePicture } from "./picture";

/** A button of that switch, in the interface's pixels. */
const BUTTON = new DOMRect(0, 0, 68, 28);
/** About as often as a screen draws. */
const EVERY = 12;
let going: Carry | null = null;

/** `home` is where the switch is. Let go there, the mode stays. */
export async function liftFromBuild(mode: Layout, home: () => DOMRect | undefined): Promise<void> {
  if (going || !canLeave(mode)) return;
  const ask = async () => {
    const now = await call("carry_pointer").catch(() => null);
    return now && { ...now, clientX: now.x / devicePixelRatio, clientY: now.y / devicePixelRatio };
  };
  const first = await ask();
  if (!first?.held || going) return;
  const picture = modePicture(layoutOf(mode).label, BUTTON);
  if (!picture) return;
  const mine = carry({ kind: "mode", mode }, picture, first);
  going = mine;
  try {
    for (;;) {
      await new Promise((done) => setTimeout(done, EVERY));
      const now = await ask();
      if (!now || now.escape) return mine.cancel();
      if (now.held) {
        mine.move(now);
        continue;
      }
      const box = home();
      const back =
        box &&
        now.clientX >= box.left &&
        now.clientX <= box.right &&
        now.clientY >= box.top &&
        now.clientY <= box.bottom;
      if (back) return mine.cancel();
      await mine.drop(now);
      return;
    }
  } finally {
    going = null;
  }
}
