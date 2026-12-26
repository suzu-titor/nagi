/** Boxes to tick, callouts and toggles. Each stays the Markdown it is written as. */
import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, type Range, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { CALLOUT, KIND_NAMES, type Kind, kindOf } from "../callouts";

type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];

/** Whether the caret is at a mark, which then shows what it is made of. */
const touched = (state: EditorState, from: number, to: number) =>
  state.selection.ranges.some((r) => r.from <= to && r.to >= from);

/* Tasks ----------------------------------------------------------------- */

export interface TaskPlace {
  /** From the marker of the list to the space after the box. */
  from: number;
  to: number;
  box: number;
  done: boolean;
  /** Where its text ends. */
  end: number;
}

/** The box of a list item. Null when it has none, or when its marks are being written. */
export function taskOf(state: EditorState, item: SyntaxNode): TaskPlace | null {
  const task = item.getChild("Task");
  const marker = task?.getChild("TaskMarker");
  const mark = item.getChild("ListMark");
  if (!task || !marker || !mark) return null;
  const bullet = /[-*+]/.test(state.sliceDoc(mark.from, mark.to));
  const from = bullet ? mark.from : marker.from;
  const to = marker.to + (/[ \t]/.test(state.sliceDoc(marker.to, marker.to + 1)) ? 1 : 0);
  if (touched(state, from, to - 1)) return null;
  const done = /x/i.test(state.sliceDoc(marker.from, marker.to));
  return { from, to, box: marker.from + 1, done, end: task.to };
}

class Box extends WidgetType {
  constructor(
    readonly done: boolean,
    readonly at: number,
  ) {
    super();
  }
  override eq(o: Box): boolean {
    return o.done === this.done && o.at === this.at;
  }
  override toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "nb-task";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.done;
    box.tabIndex = -1;
    box.setAttribute("aria-label", this.done ? "Done" : "To do");
    // The caret stays where it was.
    box.onmousedown = (e) => e.preventDefault();
    box.onclick = (e) => {
      e.preventDefault();
      flip(view, this.at);
    };
    wrap.append(box);
    return wrap;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

function flip(view: EditorView, at: number): void {
  const now = view.state.sliceDoc(at, at + 1);
  view.dispatch({
    changes: { from: at, to: at + 1, insert: now === " " ? "x" : " " },
    userEvent: "input.task",
  });
}

/** Ticks the tasks of the lines with the selection. */
export function tickHere(view: EditorView): boolean {
  const { state } = view;
  const boxes = new Set<number>();
  for (const { from, to } of state.selection.ranges) {
    for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n += 1) {
      const line = state.doc.line(n);
      const m = /^[\s>]*(?:[-*+]|\d+[.)])[ \t]+\[(?=[ xX]\])/.exec(line.text);
      if (m) boxes.add(line.from + m[0].length);
    }
  }
  if (!boxes.size) return false;
  const open = [...boxes].some((at) => state.sliceDoc(at, at + 1) === " ");
  view.dispatch({
    changes: [...boxes].map((at) => ({ from: at, to: at + 1, insert: open ? "x" : " " })),
    userEvent: "input.task",
  });
  return true;
}

const finished = Decoration.mark({ class: "nb-done" });

const tasks = ViewPlugin.fromClass(
  class {
    all: DecorationSet;
    constructor(view: EditorView) {
      this.all = this.build(view);
    }
    update(u: ViewUpdate) {
      const read = syntaxTree(u.startState) !== syntaxTree(u.state);
      if (u.docChanged || u.viewportChanged || u.selectionSet || read) {
        this.all = this.build(u.view);
      }
    }
    build({ state, visibleRanges }: EditorView): DecorationSet {
      const out: Range<Decoration>[] = [];
      for (const { from, to } of visibleRanges) {
        syntaxTree(state).iterate({
          from,
          to,
          enter: (node) => {
            const task = node.name === "ListItem" ? taskOf(state, node.node) : null;
            if (!task) return;
            const widget = new Box(task.done, task.box);
            out.push(Decoration.replace({ widget }).range(task.from, task.to));
            if (task.done && task.end > task.to) out.push(finished.range(task.to, task.end));
          },
        });
      }
      return Decoration.set(out, true);
    }
  },
  { decorations: (p) => p.all },
);

/* Callouts and toggles ---------------------------------------------------- */

interface Callout {
  kind: Kind;
  /** The word as written, which names a kind that Nagi does not know. */
  word: string;
  from: number;
  /** The end of the first line, and of the last one. */
  head: number;
  to: number;
  /** `[!note]-` and the space after it. */
  mark: { from: number; to: number };
  /** Where the sign is that says whether it is folded. */
  sign: number | null;
  folded: boolean;
  titled: boolean;
}

function findCallouts(state: EditorState): Callout[] {
  const { doc } = state;
  const out: Callout[] = [];
  let fence = "";
  let open: Callout | null = null;
  for (let n = 1; n <= doc.lines; n += 1) {
    const line = doc.line(n);
    const { text } = line;
    if (open) {
      if (/^ {0,3}>/.test(text)) {
        open.to = line.to;
        continue;
      }
      open = null;
    }
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(text)?.[1];
    if (mark && (!fence || mark.startsWith(fence))) fence = fence ? "" : mark;
    if (fence) continue;
    const m = CALLOUT.exec(text);
    if (!m) continue;
    const [, lead = "", word = "", sign, title = ""] = m;
    const from = line.from + lead.length;
    const end = from + word.length + 3;
    open = {
      kind: kindOf(word),
      word,
      from: line.from,
      head: line.to,
      to: line.to,
      mark: { from, to: title ? line.to - title.length : line.to },
      sign: sign ? end : null,
      folded: sign === "-",
      titled: !!title.trim(),
    };
    out.push(open);
  }
  return out;
}

const chevron =
  '<svg class="ui-icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m6.4 4.4 3.4 3.6-3.4 3.6" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/></svg>';

class Head extends WidgetType {
  constructor(readonly callout: Callout) {
    super();
  }
  override eq({ callout: o }: Head): boolean {
    const c = this.callout;
    return o.word === c.word && o.sign === c.sign && o.folded === c.folded && o.titled === c.titled;
  }
  override toDOM(view: EditorView): HTMLElement {
    const { kind, word, sign, folded, titled } = this.callout;
    const el = document.createElement("span");
    el.className = "nb-callout-head";
    el.dataset.kind = kind;
    if (sign === null) {
      if (kind !== "toggle")
        el.append(Object.assign(document.createElement("i"), { ariaHidden: "true" }));
    } else {
      const fold = document.createElement("button");
      fold.type = "button";
      fold.tabIndex = -1;
      fold.className = "nb-fold";
      fold.innerHTML = chevron;
      fold.title = folded ? "Show what is inside" : "Fold";
      fold.setAttribute("aria-label", fold.title);
      fold.setAttribute("aria-expanded", String(!folded));
      fold.onmousedown = (e) => e.preventDefault();
      fold.onclick = () =>
        view.dispatch({
          changes: { from: sign, to: sign + 1, insert: folded ? "+" : "-" },
          userEvent: "input.fold",
        });
      el.append(fold);
    }
    if (!titled) {
      const name = document.createElement("span");
      name.textContent = kindOf(word) === kind && kind !== "note" ? KIND_NAMES[kind] : named(word);
      el.append(name);
    }
    return el;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

/** A word Nagi has no look for still says what the writer meant. */
const named = (word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

interface Callouts {
  all: Callout[];
  shown: DecorationSet;
  hidden: DecorationSet;
}

function drawCallouts(state: EditorState, all: Callout[]): Callouts {
  const out: Range<Decoration>[] = [];
  const hidden: Range<Decoration>[] = [];
  for (const c of all) {
    const inside = state.selection.ranges.some((r) => r.to > c.head && r.from <= c.to);
    const folded = c.folded && !inside && c.to > c.head;
    const last = state.doc.lineAt(folded ? c.head : c.to).number;
    const first = state.doc.lineAt(c.from).number;
    for (let n = first; n <= last; n += 1) {
      const ends = `${n === first ? " nb-callout-first" : ""}${n === last ? " nb-callout-last" : ""}`;
      const line = Decoration.line({
        class: `nb-callout${ends}`,
        attributes: { "data-kind": c.kind },
      });
      out.push(line.range(state.doc.line(n).from));
    }
    if (!touched(state, c.mark.from, c.mark.to - (c.titled ? 1 : 0)) || c.folded) {
      const widget = new Head(c);
      out.push(Decoration.replace({ widget }).range(c.mark.from, c.mark.to));
    }
    if (folded) hidden.push(Decoration.replace({}).range(c.head, c.to));
  }
  return {
    all,
    shown: Decoration.set(out, true),
    hidden: Decoration.set(hidden, true),
  };
}

const callouts = StateField.define<Callouts>({
  create: (state) => drawCallouts(state, findCallouts(state)),
  update(was, tr) {
    if (!tr.docChanged && !tr.selection) return was;
    const all = tr.docChanged ? findCallouts(tr.state) : was.all;
    if (!all.length && !was.all.length) return { ...was, all };
    return drawCallouts(tr.state, all);
  },
  provide: (f) => [
    EditorView.decorations.from(f, (c) => c.shown),
    // Lines can only be taken out by the state, not by a view plugin.
    EditorView.decorations.from(f, (c) => c.hidden),
    EditorView.atomicRanges.of((view) => view.state.field(f).hidden),
  ],
});

export const blocks: Extension = [tasks, callouts];
