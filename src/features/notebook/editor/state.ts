import { Annotation, StateEffect, StateField } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { Note, PageSource } from "../../../lib/contracts";
import { numbered } from "../cite";
import type { Action } from "../requests";

/** What the editor's parts may ask of the page around them. */
export interface PageHost {
  note: () => Note;
  /** The project's other pages, those of this notebook first. */
  others: () => { id: string; title: string; from: string }[];
  /** Makes a page of this notebook that a link can point to. */
  makePage: (title: string) => Promise<Note | null>;
  /** The templates of this notebook, and the text a page gets from one. */
  templates: () => { id: string; title: string }[];
  fromTemplate: (id: string) => Promise<string | null>;
  tags: () => string[];
  openTag: (name: string) => void;
  change: (body: string, addSources: PageSource[]) => void;
  openSource: (id: string, marker: HTMLElement | null) => void;
  openNote: (id: string) => void;
  openUrl: (url: string) => void;
  /** Asks about a passage, or about the whole page when the span is empty. */
  ask: (
    view: EditorView,
    action: Action,
    span: { from: number; to: number },
    text?: string,
  ) => void;
  build: (passage: string) => void;
  /** Draws the proposal for an ask, and returns its cleanup. */
  proposal: (id: string, into: HTMLElement, view: EditorView) => () => void;
  /** Esc with nothing of the editor's own left to close. */
  escape: () => boolean;
}

const hosts = new WeakMap<EditorView, PageHost>();
/** Editor states outlive the view they were made in, so they look up the page from the view. */
export const hostOf = (view: EditorView) => hosts.get(view);
export const setHost = (view: EditorView, host: PageHost) => hosts.set(view, host);

/** Sources that belong with a change and must be saved together with it. */
export const withSources = Annotation.define<PageSource[]>();

export interface PageData {
  sources: readonly PageSource[];
  /** Current titles of the pages a link can point to. */
  titles: ReadonlyMap<string, string>;
  /** The source whose passage is showing. */
  active: string | null;
  /** Citations read as titles instead of numbers. */
  named: boolean;
}
export const setPageData = StateEffect.define<PageData>();

export const pageData = StateField.define<PageData & { numbers: Map<string, number> }>({
  create: () => ({
    sources: [],
    titles: new Map(),
    active: null,
    named: false,
    numbers: new Map(),
  }),
  update(value, tr) {
    let next = value;
    for (const e of tr.effects) if (e.is(setPageData)) next = { ...next, ...e.value };
    if (next === value && !tr.docChanged) return value;
    return { ...next, numbers: numbered(tr.newDoc.toString(), next.sources) };
  },
});
