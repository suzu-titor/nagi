/** Follows the passages that replies are about while the text around them changes. */
import {
  type ChangeDesc,
  type EditorState,
  type Extension,
  StateEffect,
  StateField,
  type Transaction,
} from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { findPassage, paragraphEnd, type Span } from "../passage";
import { hostOf } from "./state";

export interface Asked extends Span {
  id: string;
  original: string;
  /** The passage is still there, word for word. */
  found: boolean;
  /** False while its place is only a guess, as after a restart. */
  known: boolean;
  /** Its reply is on screen. Others keep their place without showing. */
  shown: boolean;
}

/** The place of a passage that is being asked about right now. */
export const placeAsk = StateEffect.define<{ id: string; original: string } & Span>({
  map: (v, change) => ({ ...v, ...follow(v, change) }),
});
/** Everything that should be on screen. Places that are not known yet are looked for. */
export const showAsks = StateEffect.define<{ id: string; original: string }[]>();

const follow = (asked: Span & { original: string }, change: ChangeDesc): Span => {
  const { from, to, original } = asked;
  if (!original) {
    const at = change.mapPos(from, -1);
    return { from: at, to: at };
  }
  // Typing right before or after the passage stays outside it.
  const [start, end] = [change.mapPos(from, 1), change.mapPos(to, -1)];
  if (start < end) return { from: start, to: end };
  // All of it was taken out. What an undo puts there may be the passage again.
  return { from: change.mapPos(from, -1), to: change.mapPos(to, 1) };
};

function look(text: string, asked: Asked): Asked {
  if (!asked.original) return asked.found ? asked : { ...asked, found: true };
  const span = findPassage(text, asked.original, asked.known ? asked : null);
  if (!span) return asked.found ? { ...asked, found: false } : asked;
  if (asked.found && span.from === asked.from && span.to === asked.to) return asked;
  return { ...asked, ...span, found: true, known: true };
}

function update(all: readonly Asked[], tr: Transaction): readonly Asked[] {
  let next = all;
  if (tr.docChanged && all.length > 0) {
    const text = tr.newDoc.toString();
    next = all.map((a) => look(text, { ...a, ...follow(a, tr.changes) }));
  }
  for (const e of tr.effects) {
    if (e.is(placeAsk)) {
      // The list of asks may have arrived first, with only a guess at the place.
      const others = next.filter((a) => a.id !== e.value.id);
      next = [...others, { ...e.value, found: true, known: true, shown: true }];
    } else if (e.is(showAsks)) {
      const text = tr.newDoc.toString();
      const known = next.map((a) => ({ ...a, shown: e.value.some((v) => v.id === a.id) }));
      const fresh = e.value
        .filter((v) => !known.some((a) => a.id === v.id))
        .map(({ id, original }) => {
          const span = findPassage(text, original, null);
          const known = span !== null || !original;
          const end = { from: text.length, to: text.length };
          return { id, original, ...(span ?? end), found: known, known, shown: true };
        });
      next = [...known, ...fresh];
    }
  }
  return next;
}

class Proposal extends WidgetType {
  constructor(readonly id: string) {
    super();
  }
  override eq(o: Proposal): boolean {
    return o.id === this.id;
  }
  override toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("div");
    el.className = "nb-proposal-place";
    const stop = hostOf(view)?.proposal(this.id, el, view);
    // The reply grows while it is written, and the editor has to know its height.
    const sizes = new ResizeObserver(() => view.requestMeasure());
    sizes.observe(el);
    cleanups.set(el, () => {
      sizes.disconnect();
      stop?.();
    });
    return el;
  }
  override destroy(el: HTMLElement): void {
    cleanups.get(el)?.();
    cleanups.delete(el);
  }
  override ignoreEvent(): boolean {
    return true;
  }
}
const cleanups = new WeakMap<HTMLElement, () => void>();

const passage = Decoration.mark({ class: "nb-asked" });

/**
 * The reply's place under its paragraph. It hangs from the line after it: when a block hangs from
 * the end of a line, CodeMirror 6.44 loses the line break behind it with every key typed there.
 */
function below(state: EditorState, a: Asked) {
  const { to, number } = state.doc.lineAt(paragraphEnd(state.doc.toString(), a.to));
  const last = number === state.doc.lines;
  const widget = new Proposal(a.id);
  return Decoration.widget({ widget, block: true, side: last ? 1 : -1 }).range(last ? to : to + 1);
}

export const askedField = StateField.define<readonly Asked[]>({
  create: () => [],
  update,
  provide: (field) => [
    EditorView.decorations.compute([field, "doc"], (state) => {
      const out = state.field(field).flatMap((a) => {
        if (!a.shown) return [];
        const mark = a.found && a.to > a.from ? [passage.range(a.from, a.to)] : [];
        return [...mark, below(state, a)];
      });
      return Decoration.set(out, true);
    }),
  ],
});

export const askedAt = (state: EditorState, id: string) =>
  state.field(askedField).find((a) => a.id === id);

export const asked: Extension = askedField;
