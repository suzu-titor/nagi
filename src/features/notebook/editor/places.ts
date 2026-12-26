/** Where the caret can be around boxes, callouts and folds, and what the keys do there. */
import {
  type ChangeSpec,
  EditorSelection,
  EditorState,
  type Extension,
  type Line,
  Prec,
  type SelectionRange,
} from "@codemirror/state";
import { type Command, type EditorView, keymap } from "@codemirror/view";
import { calloutAt, calloutText, fold, shutAt } from "./blocks";
import { taskText } from "./tasks";

/** Where a line's own text starts. What is before it is drawn as a box or a mark. */
export function textStart(state: EditorState, line: Line): number {
  return taskText(state, line) ?? calloutText(state, line) ?? line.from;
}

/**
 * Keeps the caret in the words that are there to read: not before a box, where a letter would
 * end the task, and not in lines that are folded away.
 */
function placed(state: EditorState, range: SelectionRange, pointer: boolean): SelectionRange {
  const { head, anchor, empty } = range;
  const line = state.doc.lineAt(head);
  const start = textStart(state, line);
  if (empty) {
    const shut = shutAt(state, head);
    const at = shut && head > shut.head ? shut.head : Math.max(head, start);
    return at === head ? range : EditorSelection.cursor(at);
  }
  // Shift+Home takes the text of the line. Once more to the left takes the box with it.
  const passed = !pointer && state.selection.main.head === start;
  const within = anchor >= start && anchor <= line.to;
  return head < start && within && !passed ? EditorSelection.range(anchor, start) : range;
}

const caret = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.docChanged || !tr.isUserEvent("select")) return tr;
  const pointer = tr.isUserEvent("select.pointer");
  const ranges = tr.selection.ranges.map((r) => placed(tr.startState, r, pointer));
  if (ranges.every((r, n) => r === tr.selection?.ranges[n])) return tr;
  return [tr, { selection: EditorSelection.create(ranges, tr.selection.mainIndex) }];
});

/** The line and its caret, when nothing is selected. */
function here({ state }: EditorView) {
  const { ranges, main } = state.selection;
  if (ranges.length > 1 || !main.empty) return null;
  const line = state.doc.lineAt(main.head);
  return { at: main.head, line, start: textStart(state, line) };
}

const go = (view: EditorView, anchor: number) => {
  view.dispatch({ selection: { anchor }, scrollIntoView: true, userEvent: "select" });
  return true;
};
const change = (view: EditorView, changes: ChangeSpec, anchor: number, userEvent: string) => {
  view.dispatch({ changes, selection: { anchor }, scrollIntoView: true, userEvent });
  return true;
};

/** From the start of a line's text to the end of the line above, past its box or mark. */
const left: Command = (view) => {
  const now = here(view);
  if (!now || now.at !== now.start || now.start === now.line.from) return false;
  return now.line.from === 0 || go(view, now.line.from - 1);
};

/** From the title of something folded to what comes after it. */
const right: Command = (view) => {
  const now = here(view);
  const shut = now && shutAt(view.state, now.at);
  if (!shut || now.at !== shut.head) return false;
  return shut.to === view.state.doc.length || go(view, shut.to + 1);
};

/** Takes out the end of a line and what the next one starts with. */
function join(view: EditorView, above: Line, start: number): boolean {
  const c = calloutAt(view.state, above.from);
  // A title needs a space after the mark.
  const bare = c?.from === above.from && /[\]+-]$/.test(above.text) && c.mark.to === above.to;
  const insert = bare ? " " : "";
  const changes = { from: above.to, to: start, insert };
  return change(view, changes, above.to + insert.length, "delete");
}

/** At the start of a line's text: first the box or the mark goes, and then the line. */
const backspace: Command = (view) => {
  const now = here(view);
  if (!now || now.at !== now.start || now.start === now.line.from) return false;
  const { doc } = view.state;
  const { line, start } = now;
  if (taskText(view.state, line) !== null) {
    return change(view, { from: start - 4, to: start }, start - 4, "delete");
  }
  const c = calloutAt(view.state, line.from);
  if (!c) return false;
  if (c.from === line.from) {
    return change(view, { from: c.mark.from, to: start }, c.mark.from, "delete");
  }
  const above = doc.line(line.number - 1);
  if (line.to > start || line.to < c.to) return join(view, above, start);
  // An empty last line leaves the callout. Right under it, words would still belong to it.
  const insert = calloutText(view.state, above) === above.to ? "" : "\n";
  const changes = { from: line.from, to: line.to, insert };
  return change(view, changes, line.from + insert.length, "delete");
};

/** Delete never takes what cannot be seen: it opens a fold, and joins only the words of a line. */
const remove: Command = (view) => {
  const now = here(view);
  if (!now) return false;
  const { state } = view;
  const shut = shutAt(state, now.at);
  if (shut && now.at === shut.head) {
    fold(view, shut);
    return true;
  }
  if (now.at !== now.line.to || !now.line.length || now.at === state.doc.length) return false;
  const next = state.doc.line(now.line.number + 1);
  const start = textStart(state, next);
  return start > next.from && join(view, now.line, start);
};

/** Enter after the title of something folded goes on under all of it. */
const enter: Command = (view) => {
  const now = here(view);
  const shut = now && shutAt(view.state, now.at);
  if (!shut || now.at !== shut.head) return false;
  return change(view, { from: shut.to, insert: "\n\n" }, shut.to + 2, "input");
};

export const places: Extension = [
  caret,
  Prec.highest(
    keymap.of([
      { key: "ArrowLeft", run: left },
      { key: "Mod-ArrowLeft", run: left },
      { key: "ArrowRight", run: right },
      { key: "Mod-ArrowRight", run: right },
      { key: "Backspace", run: backspace, shift: backspace },
      { key: "Mod-Backspace", run: backspace },
      { key: "Delete", run: remove },
      { key: "Mod-Delete", run: remove },
      { key: "Enter", run: enter },
    ]),
  ),
];
