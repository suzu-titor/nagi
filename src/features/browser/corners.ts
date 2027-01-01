import type { Sheet } from "../../lib/commands/system";
import { call } from "../../lib/ipc";

/** The power of a CSS corner shape's curve: 2 is a circle's. */
function exponent(shape: string): number {
  const given = /superellipse\(\s*([\d.]+)/.exec(shape)?.[1];
  if (given) return 2 ** Number(given);
  return shape.startsWith("squircle") ? 4 : 2;
}

/** The curve an element's own corners have. */
export const curveOf = (style: CSSStyleDeclaration): number =>
  exponent(style.getPropertyValue("corner-shape"));

const CORNERS = ["TopLeft", "TopRight", "BottomRight", "BottomLeft"] as const;

/**
 * The corners of the sheet this page lies on, where the page reaches them. A page is a square
 * native window, so the core rounds it to match.
 */
export function sheetAround(pane: Element): Sheet | null {
  // High contrast draws its own edges and colours, so a patch of chrome would stand out.
  if (typeof matchMedia === "function" && matchMedia("(forced-colors: active)").matches) {
    return null;
  }
  const el = pane.closest(".sheet");
  if (!el) return null;
  const page = pane.getBoundingClientRect();
  const sheet = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const meets = (side: "left" | "top" | "right" | "bottom") =>
    Math.abs(sheet[side] - page[side]) < 1;
  const radii = CORNERS.map((name) => {
    const reached =
      meets(name.startsWith("Top") ? "top" : "bottom") &&
      meets(name.endsWith("Left") ? "left" : "right");
    return (reached && Number.parseFloat(style[`border${name}Radius`])) || 0;
  }) as Sheet["radii"];
  if (!radii.some(Boolean)) return null;
  return {
    radii,
    scale: devicePixelRatio,
    exponent: curveOf(style),
    color: getComputedStyle(document.documentElement).getPropertyValue("--chrome").trim(),
  };
}

/**
 * What the core was last told of each page. It keeps that while the page is away, and also when
 * this interface starts anew, so a page not in here yet is told even that it is square.
 */
const told = new Map<string, string>();
/** What it is to be told, of pages that are being told something. One at a time and in order. */
const next = new Map<string, Sheet | null>();

/** The core forgets the corners of a page that is closed by itself. */
export const forgetCorners = (id: string) => void told.delete(id);

/** Tells the core how a page's sheet is rounded, when that has changed. */
export async function roundPage(id: string, sheet: Sheet | null): Promise<void> {
  const busy = next.has(id);
  if (!busy && told.get(id) === JSON.stringify(sheet)) return;
  next.set(id, sheet);
  if (busy) return;
  try {
    for (let said = ""; ; ) {
      const now = next.get(id) ?? null;
      const saying = JSON.stringify(now);
      if (saying === said) break;
      await call("frame_corners", { id, sheet: now });
      told.set(id, saying);
      said = saying;
    }
  } catch {
    // The record stays as it was, so the next layout tick tries again.
  } finally {
    next.delete(id);
  }
}
