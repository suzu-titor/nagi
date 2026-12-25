/**
 * When the person last typed or clicked. Work that ends a moment after it was asked for
 * looks here first, so it never takes the keyboard from what they have gone on to.
 */
let last = 0;
const note = () => {
  last = performance.now();
};
for (const kind of ["pointerdown", "keydown", "input"]) {
  addEventListener(kind, note, { capture: true, passive: true });
}

const writes = (element: Element | null) =>
  element instanceof HTMLElement &&
  (element.isContentEditable || element.matches("input, textarea, select"));

/** The person has gone on to write somewhere else since `began`, by `performance.now()`. */
export const movedOn = (began: number) => last > began && writes(document.activeElement);
