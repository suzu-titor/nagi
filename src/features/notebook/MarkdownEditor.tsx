import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { createEffect, onCleanup, onMount } from "solid-js";

export function MarkdownEditor(props: {
  value: string;
  noteId: string;
  onChange: (value: string) => void;
  label: string;
}) {
  let host: HTMLDivElement | undefined;
  let view: EditorView | undefined;
  let applying = false;
  let shownId = "";

  function sync(): void {
    if (!view) return;
    const next = props.value;
    const id = props.noteId;
    if (id === shownId && view.state.doc.toString() === next) return;
    applying = true;
    shownId = id;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: next },
    });
    applying = false;
  }

  onMount(() => {
    if (!host) return;
    shownId = props.noteId;
    view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: props.value,
        extensions: [
          history(),
          markdown(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": props.label }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || applying) return;
            props.onChange(update.state.doc.toString());
          }),
          EditorView.theme({
            "&": {
              height: "100%",
              fontSize: "13px",
              backgroundColor: "transparent",
              color: "var(--ink)",
            },
            ".cm-scroller": {
              fontFamily: "var(--font-ui)",
              lineHeight: "1.5",
            },
            ".cm-content": {
              padding: "8px 0",
              caretColor: "var(--ink)",
            },
            ".cm-line": { padding: "0" },
            ".cm-gutters": { display: "none" },
            "&.cm-focused": { outline: "none" },
          }),
        ],
      }),
    });
  });

  createEffect(() => {
    props.value;
    props.noteId;
    sync();
  });

  onCleanup(() => {
    view?.destroy();
    view = undefined;
  });

  return (
    <div
      class="note-editor"
      ref={(el) => {
        host = el;
      }}
    />
  );
}
