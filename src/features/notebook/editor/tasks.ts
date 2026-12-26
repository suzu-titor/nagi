/** Boxes to tick. Each stays the `- [ ]` it is written as. */
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Line, Range } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";

type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];

export interface TaskPlace {
  /** From the marker of the list to the space after the box. */
  from: number;
  to: number;
  done: boolean;
  /** Where its text ends. */
  end: number;
}

/** The box of a list item. Null when it has none. */
export function taskOf(state: EditorState, item: SyntaxNode): TaskPlace | null {
  const task = item.getChild("Task");
  const marker = task?.getChild("TaskMarker");
  const mark = item.getChild("ListMark");
  if (!task || !marker || !mark) return null;
  // A number stays beside its box.
  const bullet = /[-*+]/.test(state.sliceDoc(mark.from, mark.to));
  const done = /x/i.test(state.sliceDoc(marker.from, marker.to));
  return { from: bullet ? mark.from : marker.from, to: marker.to + 1, done, end: task.to };
}

/** What a line with a box starts with, up to the character inside the brackets. */
const BOXED = /^(?:[ \t]|>|(?:[-*+]|\d+[.)])[ \t])*\[(?=[ xX]\][ \t])/;

/** Where the character inside the brackets is, in a line that has a box. */
function boxIn(state: EditorState, line: Line): number | null {
  const lead = BOXED.exec(line.text)?.[0].length;
  if (!lead) return null;
  const at = line.from + lead;
  return syntaxTree(state).resolveInner(at, 0).name === "TaskMarker" ? at : null;
}

/** Where the text of a task starts. Null for any other line. */
export function taskText(state: EditorState, line: Line): number | null {
  const box = boxIn(state, line);
  return box === null ? null : box + 3;
}

function flip(view: EditorView, boxes: number[]): void {
  const open = boxes.some((at) => view.state.sliceDoc(at, at + 1) === " ");
  view.dispatch({
    changes: boxes.map((at) => ({ from: at, to: at + 1, insert: open ? "x" : " " })),
    annotations: isolateHistory.of("full"),
    userEvent: "input.task",
  });
}

/** Ticks the tasks of the lines with the selection. */
export function tickHere(view: EditorView): boolean {
  const { state } = view;
  const boxes = new Set<number>();
  for (const { from, to } of state.selection.ranges) {
    for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n += 1) {
      const at = boxIn(state, state.doc.line(n));
      if (at !== null) boxes.add(at);
    }
  }
  if (!boxes.size) return false;
  flip(view, [...boxes]);
  return true;
}

class Box extends WidgetType {
  constructor(readonly done: boolean) {
    super();
  }
  override eq(o: Box): boolean {
    return o.done === this.done;
  }
  override toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "nb-task";
    const box = document.createElement("span");
    box.className = "md-box";
    box.role = "checkbox";
    box.ariaChecked = String(this.done);
    box.ariaLabel = this.done ? "Done" : "To do";
    box.title = "Ctrl+Enter";
    // The caret stays where it was.
    wrap.onmousedown = (e) => e.preventDefault();
    wrap.onclick = () => {
      const at = boxIn(view.state, view.state.doc.lineAt(view.posAtDOM(wrap)));
      if (at !== null) flip(view, [at]);
    };
    wrap.append(box);
    return wrap;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}
const open = Decoration.replace({ widget: new Box(false) });
const ticked = Decoration.replace({ widget: new Box(true) });
const finished = Decoration.mark({ class: "nb-done" });

const drawn = ViewPlugin.fromClass(
  class {
    boxes: DecorationSet = Decoration.none;
    done: DecorationSet = Decoration.none;
    constructor(view: EditorView) {
      this.build(view);
    }
    update(u: ViewUpdate) {
      const read = syntaxTree(u.startState) !== syntaxTree(u.state);
      if (u.docChanged || u.viewportChanged || read) this.build(u.view);
    }
    build({ state, visibleRanges }: EditorView) {
      const boxes: Range<Decoration>[] = [];
      const done: Range<Decoration>[] = [];
      for (const { from, to } of visibleRanges) {
        syntaxTree(state).iterate({
          from,
          to,
          enter: (node) => {
            const task = node.name === "ListItem" ? taskOf(state, node.node) : null;
            if (!task) return;
            boxes.push((task.done ? ticked : open).range(task.from, task.to));
            if (task.done && task.end > task.to) done.push(finished.range(task.to, task.end));
          },
        });
      }
      this.boxes = Decoration.set(boxes, true);
      this.done = Decoration.set(done, true);
    }
  },
  {
    provide: (p) => [
      EditorView.decorations.of((v) => v.plugin(p)?.boxes ?? Decoration.none),
      EditorView.decorations.of((v) => v.plugin(p)?.done ?? Decoration.none),
      EditorView.atomicRanges.of((v) => v.plugin(p)?.boxes ?? Decoration.none),
    ],
  },
);

export const tasks: Extension = drawn;
