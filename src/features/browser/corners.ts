import type { Sheet } from "../../lib/commands/system";
import { call } from "../../lib/ipc";

/** The power of a CSS corner shape's curve: 2 is a circle's. */
function exponent(shape: string): number {
  const given = /superellipse\(\s*([\d.]+)/.exec(shape)?.[1];
  if (given) return 2 ** Number(given);
  return shape.startsWith("squircle") ? 4 : 2;
}

/**
 * The rounded sheet this page fills to its top corners, if it does. A page is a square native
 * window, so the core rounds it to match.
 */
export function sheetAround(pane: Element): Sheet | null {
  // High contrast draws its own edges and colours, so a patch of chrome would stand out.
  if (typeof matchMedia === "function" && matchMedia("(forced-colors: active)").matches) {
    return null;
  }
  const page = pane.getBoundingClientRect();
  const meets = (a: number, b: number) => Math.abs(a - b) < 1;
  for (let el = pane.parentElement; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    const left = Number.parseFloat(style.borderTopLeftRadius) || 0;
    const right = Number.parseFloat(style.borderTopRightRadius) || 0;
    if (!left && !right) continue;
    const sheet = el.getBoundingClientRect();
    // Something between, such as a bar above the page: its own corners are not the sheet's.
    if (!meets(sheet.top, page.top)) return null;
    const found = {
      left: meets(sheet.left, page.left) ? left : 0,
      right: meets(sheet.right, page.right) ? right : 0,
      exponent: exponent(style.getPropertyValue("corner-shape")),
      color: getComputedStyle(document.documentElement).getPropertyValue("--chrome").trim(),
    };
    return found.left || found.right ? found : null;
  }
  return null;
}

const rounded = new Set<string>();

/** Rounds a page on screen, or takes its corners away. */
export async function roundPage(id: string, sheet: Sheet | null): Promise<void> {
  if (!sheet && !rounded.has(id)) return;
  if (sheet) rounded.add(id);
  else rounded.delete(id);
  await call("frame_corners", { id, sheet }).catch(() => {});
}
