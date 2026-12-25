/**
 * The new tab pages that have a search field on screen, by tab. While one does, the
 * address field above it steps back and sends the keyboard there.
 */
import { createSignal } from "solid-js";

const [fields, setFields] = createSignal<ReadonlyMap<string, HTMLInputElement>>(new Map());

export const searchFieldFor = (tabId: string | undefined): HTMLInputElement | undefined =>
  fields().get(tabId ?? "");

/** Returns what takes it off again. */
export function offerSearchField(tabId: string | undefined, input: HTMLInputElement): () => void {
  const key = tabId ?? "";
  setFields((known) => new Map(known).set(key, input));
  return () =>
    setFields((known) => {
      if (known.get(key) !== input) return known;
      const next = new Map(known);
      next.delete(key);
      return next;
    });
}
