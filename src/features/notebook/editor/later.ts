/** Words that something made elsewhere takes the place of, such as a page that is being saved. */
import { type Extension, StateEffect, StateField } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

interface Place {
  key: number;
  from: number;
  to: number;
}
const keep = StateEffect.define<Place>();
const drop = StateEffect.define<number>();

const places = StateField.define<readonly Place[]>({
  create: () => [],
  update(all, tr) {
    let next = all;
    if (tr.docChanged && all.length) {
      next = all.map(({ key, from, to }) => ({
        key,
        from: tr.changes.mapPos(from, 1),
        to: tr.changes.mapPos(to, -1),
      }));
    }
    for (const e of tr.effects) {
      if (e.is(keep)) next = [...next, e.value];
      if (e.is(drop)) next = next.filter((p) => p.key !== e.value);
    }
    return next;
  },
});

let serial = 0;
/**
 * Waits for something and then puts it where these words are, if they are still there: the
 * person may have written on, taken them out, or turned the page.
 */
export async function inPlaceOf<T>(
  view: EditorView,
  from: number,
  to: number,
  wait: Promise<T | null>,
  put: (made: T, from: number, to: number) => void,
): Promise<void> {
  serial += 1;
  const key = serial;
  const words = view.state.sliceDoc(from, to);
  view.dispatch({ effects: keep.of({ key, from, to }) });
  const made = await wait;
  const place = view.state.field(places, false)?.find((p) => p.key === key);
  if (!place) return;
  view.dispatch({ effects: drop.of(key) });
  if (made === null || view.state.sliceDoc(place.from, place.to) !== words) return;
  put(made, place.from, place.to);
}

export const later: Extension = places;
