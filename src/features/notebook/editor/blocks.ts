/** Callouts and toggles. Each stays the Markdown it is written as. */
import { isolateHistory } from "@codemirror/commands";
import {
  type EditorState,
  type Extension,
  type Line,
  type Range,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { openMenu } from "../../../ui";
import { CALLOUT, calloutName, KIND_NAMES, KINDS, type Kind, kindOf } from "../callouts";
import { askedField } from "./asked";

export interface Callout {
  kind: Kind;
  /** The word as written, which names a kind that Nagi does not know. */
  word: string;
  from: number;
  /** The end of the first line, and of the last one. */
  head: number;
  to: number;
  /** `[!note]-` and the space after it. */
  mark: { from: number; to: number };
  /** Where the sign is, or would be, that says whether it is folded. */
  sign: number;
  /** A toggle can always be folded, the others when they have the sign. */
  folds: boolean;
  folded: boolean;
  titled: boolean;
}

const QUOTE = /^ {0,3}> ?/;
const FENCE = /^(`{3,}|~{3,})/;
/** Starts something of its own, so it does not go on with the quote above it. */
const OWN =
  /^\s*(?:$|[-*+][ \t]|\d+[.)][ \t]|#{1,6}[ \t]|`{3}|~{3}|([-*_])[ \t]*(?:\1[ \t]*){2,}$)/;

/** Goes over the whole page with every key, so it looks at a line only as far as it must. */
export function findCallouts(state: EditorState): Callout[] {
  const out: Callout[] = [];
  let open: Callout | null = null;
  let quoted = false;
  let fence = "";
  let above = "";
  let at = 0;
  for (const text of state.doc.iterLines()) {
    const from = at;
    const to = from + text.length;
    at = to + 1;
    const lead: string | undefined = QUOTE.exec(text)?.[0];
    if (lead === undefined) {
      const mark = FENCE.exec(text.trimStart())?.[1] ?? "";
      if (fence) {
        if (mark.startsWith(fence)) fence = "";
        continue;
      }
      // Markdown lets a paragraph of a quote go on without the mark.
      if (quoted && !OWN.test(above) && !OWN.test(text)) {
        if (open) open.to = to;
        above = text;
        continue;
      }
      open = null;
      quoted = false;
      fence = mark;
      continue;
    }
    if (fence) continue;
    above = text.slice(lead.length);
    if (quoted) {
      if (open) open.to = to;
      continue;
    }
    quoted = true;
    const m = CALLOUT.exec(text);
    if (!m) continue;
    const [, before = "", word = "", sign, title = ""] = m;
    const start = from + before.length;
    const kind = kindOf(word);
    open = {
      ...{ kind, word, from, to, head: to },
      mark: { from: start, to: to - title.length },
      sign: start + word.length + 3,
      folds: !!sign || kind === "toggle",
      folded: sign === "-",
      titled: !!title.trim(),
    };
    out.push(open);
  }
  return out;
}

const CHEVRON =
  '<svg class="ui-icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m6.4 4.4 3.4 3.6-3.4 3.6" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const at = (view: EditorView, el: HTMLElement) => calloutAt(view.state, view.posAtDOM(el));

class Head extends WidgetType {
  constructor(readonly callout: Callout) {
    super();
  }
  override eq({ callout: o }: Head): boolean {
    const c = this.callout;
    return (
      o.word === c.word && o.folds === c.folds && o.folded === c.folded && o.titled === c.titled
    );
  }
  override toDOM(view: EditorView): HTMLElement {
    const { kind, word, folds, folded, titled } = this.callout;
    const el = document.createElement("span");
    el.className = "nb-callout-head";
    const press = (className: string, label: string, run: (c: Callout) => void) => {
      const button = document.createElement("button");
      button.type = "button";
      // Reached with Ctrl+Enter from the line.
      button.tabIndex = -1;
      button.className = className;
      button.title = label;
      button.ariaLabel = label;
      button.onmousedown = (e) => e.preventDefault();
      button.onclick = () => {
        const now = at(view, el);
        if (now) run(now);
      };
      el.append(button);
      return button;
    };
    if (folds) {
      const label = folded ? "Show what is inside" : "Fold";
      const button = press("nb-fold", label, (c) => fold(view, c));
      button.innerHTML = CHEVRON;
      button.ariaExpanded = String(!folded);
    }
    if (kind !== "toggle") {
      const button = press("nb-kind", `${KIND_NAMES[kind]}. Change what kind it is`, (c) =>
        chooseKind(view, c, button),
      );
      const mark = document.createElement("i");
      mark.className = "md-callout-mark";
      button.append(mark);
    }
    if (!titled) {
      const name = document.createElement("span");
      name.className = "nb-callout-name";
      name.textContent = calloutName(word);
      el.append(name);
    }
    return el;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

/** Folds or opens a callout. The caret does not stay in what is folded away. */
export function fold(view: EditorView, c: Callout): void {
  const { main } = view.state.selection;
  const inside = main.to > c.head && main.from <= c.to;
  const written = /[+-]/.test(view.state.sliceDoc(c.sign, c.sign + 1));
  view.dispatch({
    changes: { from: c.sign, to: c.sign + Number(written), insert: c.folded ? "+" : "-" },
    selection: !c.folded && inside ? { anchor: c.head + Number(!written) } : undefined,
    annotations: isolateHistory.of("full"),
    userEvent: "input.fold",
  });
}

function chooseKind(view: EditorView, c: Callout, under: HTMLElement | { x: number; y: number }) {
  openMenu(
    under,
    "Kind of callout",
    KINDS.filter((kind) => kind !== "toggle").map((kind) => ({
      label: KIND_NAMES[kind],
      checked: kind === c.kind,
      onSelect: () => {
        const from = c.mark.from + 2;
        view.dispatch({
          changes: { from, to: from + c.word.length, insert: kind },
          annotations: isolateHistory.of("full"),
          userEvent: "input.callout",
        });
      },
    })),
  );
}

/** Ctrl+Enter on the first line: folds what can be folded, and offers the kinds of the others. */
export function changeCallout(view: EditorView): boolean {
  const { head } = view.state.selection.main;
  const c = calloutAt(view.state, head);
  if (!c || head > c.head) return false;
  if (c.folds) fold(view, c);
  else {
    const box = view.coordsAtPos(c.mark.to);
    chooseKind(view, c, { x: box?.left ?? 0, y: box?.bottom ?? 0 });
  }
  return true;
}

/* Drawing ----------------------------------------------------------------- */

interface Callouts {
  all: Callout[];
  /** Where the folded ones start whose lines are out of sight. */
  shut: readonly number[];
  hidden: DecorationSet;
}

/** Folded, and neither the caret nor a reply that waits is in it. */
function shutIn(state: EditorState, all: readonly Callout[]): number[] {
  const waiting = state.field(askedField, false) ?? [];
  return all
    .filter((c) => {
      const inside = (at: number) => at > c.head && at <= c.to;
      return (
        c.folded &&
        c.to > c.head &&
        !state.selection.ranges.some((r) => inside(r.anchor) || inside(r.head)) &&
        !waiting.some((a) => a.shown && inside(a.from))
      );
    })
    .map((c) => c.from);
}

const gone = Decoration.replace({});

function hide(all: Callout[], shut: readonly number[]): Callouts {
  const wanted = new Set(shut);
  const lines = all.filter((c) => wanted.has(c.from)).map((c) => gone.range(c.head, c.to));
  return { all, shut, hidden: Decoration.set(lines) };
}

const field = StateField.define<Callouts>({
  create(state) {
    const all = findCallouts(state);
    return hide(all, shutIn(state, all));
  },
  update(was, tr) {
    const all = tr.docChanged ? findCallouts(tr.state) : was.all;
    if (!all.length) return was.all.length ? hide(all, []) : was;
    const shut = shutIn(tr.state, all);
    const same = shut.length === was.shut.length && shut.every((from, n) => from === was.shut[n]);
    return !tr.docChanged && same ? was : hide(all, shut);
  },
  // Lines can only be taken out by the state, not by a view plugin.
  provide: (f) => [
    EditorView.decorations.from(f, (c) => c.hidden),
    EditorView.atomicRanges.of((view) => view.state.field(f).hidden),
  ],
});

/** The lines and marks that are in sight. A long page has far more, and a key must not wait. */
const drawn = ViewPlugin.fromClass(
  class {
    lines: DecorationSet = Decoration.none;
    marks: DecorationSet = Decoration.none;
    constructor(view: EditorView) {
      this.build(view);
    }
    update(u: ViewUpdate) {
      const changed = u.startState.field(field) !== u.state.field(field);
      if (changed || u.viewportChanged) this.build(u.view);
    }
    build({ state, viewport }: EditorView) {
      const { doc } = state;
      const lines: Range<Decoration>[] = [];
      const marks: Range<Decoration>[] = [];
      const { all, shut } = state.field(field);
      for (const c of all) {
        if (c.to < viewport.from || c.from > viewport.to) continue;
        const end = shut.includes(c.from) ? c.head : c.to;
        const stop = Math.min(end, viewport.to);
        for (let at = Math.max(c.from, viewport.from); at <= stop; ) {
          const line = doc.lineAt(at);
          at = line.to + 1;
          const first = line.from === c.from;
          const ends = `${first ? " nb-callout-first" : ""}${line.to === end ? " nb-callout-last" : ""}`;
          const look = Decoration.line({ class: `nb-callout md-kind-${c.kind}${ends}` });
          lines.push(look.range(line.from));
          const lead = first ? 0 : (QUOTE.exec(line.text)?.[0].length ?? 0);
          if (lead) marks.push(gone.range(line.from, line.from + lead));
          if (!first) continue;
          marks.push(Decoration.replace({ widget: new Head(c) }).range(c.from, c.mark.to));
        }
      }
      this.lines = Decoration.set(lines, true);
      this.marks = Decoration.set(marks, true);
    }
  },
  {
    provide: (p) => [
      EditorView.decorations.of((v) => v.plugin(p)?.lines ?? Decoration.none),
      EditorView.decorations.of((v) => v.plugin(p)?.marks ?? Decoration.none),
      EditorView.atomicRanges.of((v) => v.plugin(p)?.marks ?? Decoration.none),
    ],
  },
);

export const calloutAt = (state: EditorState, at: number): Callout | undefined =>
  state.field(field, false)?.all.find((c) => c.from <= at && at <= c.to);

/** The callout with this position on its first line, when its lines are out of sight. */
export function shutAt(state: EditorState, at: number): Callout | undefined {
  const c = calloutAt(state, at);
  return c && state.field(field).shut.includes(c.from) ? c : undefined;
}

/** Where the text of a callout's line starts. Null for any other line. */
export function calloutText(state: EditorState, line: Line): number | null {
  const c = calloutAt(state, line.from);
  if (!c) return null;
  if (line.from === c.from) return c.mark.to;
  return line.from + (QUOTE.exec(line.text)?.[0].length ?? 0);
}

export const callouts: Extension = [field, drawn];
