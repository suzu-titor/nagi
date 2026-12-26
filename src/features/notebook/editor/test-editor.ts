/** The marks and keys of the editor without a page around them. For tests only. */
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { forceParsing } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { fireEvent } from "@solidjs/testing-library";
import { afterEach } from "vitest";
import { marks, openAtCaret } from "./marks";
import { type PageHost, pageData, setHost } from "./state";

const views: EditorView[] = [];
export function cleanEditors(): void {
  afterEach(() => {
    while (views.length) views.pop()?.destroy();
    document.body.innerHTML = "";
  });
}

/** `|` in the text is where the caret starts. */
export function mount(text: string, host: Partial<PageHost> = {}): EditorView {
  const at = text.indexOf("|");
  const doc = text.replace("|", "");
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: { anchor: Math.max(0, at) },
      extensions: [
        pageData,
        history(),
        keymap.of([{ key: "Mod-Enter", run: openAtCaret }]),
        marks,
        keymap.of([...defaultKeymap, ...historyKeymap]),
      ],
    }),
  });
  setHost(view, host as PageHost);
  views.push(view);
  // The first reading has a time limit, and a busy computer goes past it.
  forceParsing(view, doc.length, 10_000);
  view.focus();
  return view;
}

const CODES: Record<string, number> = {
  ...{ Enter: 13, Backspace: 8, Delete: 46, Home: 36, End: 35 },
  ...{ ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 },
};
/** Presses keys such as "Enter" or "Ctrl+Enter", and says where the text and the caret are. */
export function press(view: EditorView, ...keys: string[]): string {
  for (const name of keys) {
    const parts = name.split("+");
    const key = parts.pop() as string;
    fireEvent.keyDown(view.contentDOM, {
      key,
      keyCode: CODES[key] ?? key.toUpperCase().charCodeAt(0),
      ctrlKey: parts.includes("Ctrl"),
      shiftKey: parts.includes("Shift"),
    });
  }
  return show(view);
}

/** Types letter by letter, as a person does. */
export function type(view: EditorView, text: string): string {
  for (const letter of text) {
    const { from, to } = view.state.selection.main;
    const insert = () => view.state.update({ ...view.state.replaceSelection(letter) });
    const taken = view.state
      .facet(EditorView.inputHandler)
      .some((handle) => handle(view, from, to, letter, insert));
    if (!taken) view.dispatch(view.state.replaceSelection(letter), { userEvent: "input.type" });
  }
  return show(view);
}

/** The text with `|` where the caret is, or `<` and `>` around what is selected. */
export function show({ state }: EditorView): string {
  const { from, to } = state.selection.main;
  const [before, inside, after] = [
    state.sliceDoc(0, from),
    state.sliceDoc(from, to),
    state.sliceDoc(to),
  ];
  return from === to ? `${before}|${after}` : `${before}<${inside}>${after}`;
}

export const lineTexts = (view: EditorView) =>
  [...view.contentDOM.querySelectorAll(".cm-line")].map((el) => el.textContent ?? "");
