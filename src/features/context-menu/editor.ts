/** Loaded only for a right click in an editor, so that CodeMirror stays out of the first screen. */
import { redo, redoDepth, selectAll, undo, undoDepth } from "@codemirror/commands";
import { type Command, EditorView } from "@codemirror/view";
import type { History } from "./rows";

export function historyOf(inside: Element): History | undefined {
  const content = inside.closest<HTMLElement>(".cm-content");
  const view = content && EditorView.findFromDOM(content);
  if (!view) return;
  const run = (command: Command) => () => {
    view.focus();
    command(view);
  };
  return {
    canUndo: undoDepth(view.state) > 0,
    canRedo: redoDepth(view.state) > 0,
    undo: run(undo),
    redo: run(redo),
    selectAll: run(selectAll),
  };
}
