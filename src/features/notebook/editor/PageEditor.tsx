import { defaultKeymap, history, historyKeymap, isolateHistory } from "@codemirror/commands";
import {
  Annotation,
  EditorSelection,
  EditorState,
  type Extension,
  Prec,
  StateField,
  Transaction,
} from "@codemirror/state";
import { drawSelection, EditorView, keymap, placeholder, tooltips } from "@codemirror/view";
import { createComputed, createEffect, on, onCleanup, onMount, untrack } from "solid-js";
import { render } from "solid-js/web";
import type { ContextAttachment, Note, PageSource } from "../../../lib/contracts";
import { comboFromEvent, shortcutFor } from "../../shell/shortcuts";
import { adoptRuns, openAsks, partOf, setFound, settle, startAsk } from "../asks";
import { allTags, cards, isTemplate, showTag } from "../cards";
import { setEditorLink } from "../editor-link";
import { filled, templatesIn, templateText } from "../linked";
import { PageProposal } from "../PageProposal";
import { createPage, editPage, nameOf, notebooks, pages, tell, withLatest } from "../pages";
import { asParagraphs, paragraphEnd, trimmed } from "../passage";
import { writing } from "../writing";
import { asked, askedAt, askedField, placeAsk, showAsks } from "./asked";
import { marks, openAtCaret } from "./marks";
import { menus } from "./menus";
import { textStart } from "./places";
import { askHere, closeBar, openAskBox, pointer, selectionBar } from "./selection-bar";
import { hostOf, type PageHost, pageData, setHost, setPageData, withSources } from "./state";
import "./editor.css";

/** Undo history, caret and followed passages of every page opened since launch. */
const states = new Map<string, EditorState>();
let shown: { view: EditorView; noteId: string } | null = null;

/**
 * Menus and the selection bar go into the pane, not the window: a web page next
 * to it would cover them.
 */
const layer = document.createElement("div");
layer.className = "nb-layer";

const theme = EditorView.theme({
  "&": { color: "var(--ink)", backgroundColor: "transparent", font: "var(--read)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { font: "inherit", lineHeight: "inherit", overflow: "visible" },
  // A wide table scrolls in its own box and does not make the text wider.
  ".cm-content": { padding: "0", minWidth: "0", caretColor: "var(--ink)" },
  ".cm-line": { padding: "0" },
  ".cm-cursor": { borderLeftColor: "var(--ink)", borderLeftWidth: "1.5px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground":
    { background: "var(--selection)" },
  ".cm-placeholder": { color: "var(--ink-3)" },
});

/** Text that was saved somewhere else and only has to be shown. */
const fromOutside = Annotation.define<boolean>();

/** Whether the person has put the cursor in the page. It opens with one before the first word. */
const placed = StateField.define<boolean>({
  create: () => false,
  update(was, tr) {
    // What Nagi puts into the text brings the cursor along, but nobody placed it.
    if (was || tr.annotation(withSources)) return was;
    const theirs = tr.selection !== undefined || !!tr.annotation(Transaction.userEvent);
    return theirs || tr.effects.some((e) => e.is(pointer));
  },
});

const extensions: Extension = [
  history(),
  placed,
  pageData,
  marks,
  asked,
  menus,
  selectionBar,
  drawSelection(),
  Prec.high([
    // The keys for asking are the person's to choose, so they are read as they are pressed.
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (shortcutFor(comboFromEvent(event)) !== "ask") return false;
        event.preventDefault();
        return askHere(view);
      },
    }),
    keymap.of([
      { key: "Mod-Enter", run: openAtCaret },
      { key: "Escape", run: (view) => closeBar(view) || !!hostOf(view)?.escape() },
    ]),
  ]),
  keymap.of([...defaultKeymap, ...historyKeymap]),
  EditorView.lineWrapping,
  EditorView.contentAttributes.of({ "aria-label": "Page text", spellcheck: "true" }),
  placeholder(
    "Write here. Type / for lists, toggles and more, [[ to link a page, # for a tag, @ for a source.",
  ),
  tooltips({
    parent: layer,
    tooltipSpace: () => {
      const pane = (layer.parentElement ?? document.body).getBoundingClientRect();
      const { left, right, top, bottom } = pane;
      return { left: left + 8, right: right - 8, top: top + 4, bottom: bottom - 8 };
    },
  }),
  theme,
  EditorView.updateListener.of((u) => {
    // What came from outside is on the page already, and must not be saved once more.
    if (u.docChanged && !u.transactions.some((tr) => tr.annotation(fromOutside))) {
      const added = u.transactions.flatMap((tr) => tr.annotation(withSources) ?? []);
      hostOf(u.view)?.change(u.state.doc.toString(), added);
    }
    const now = u.state.field(askedField);
    if (now !== u.startState.field(askedField)) for (const a of now) setFound(a.id, a.found);
  }),
];

/** The caret starts at the first word, not before a box or a mark. */
function create(doc: string): EditorState {
  const state = EditorState.create({ doc, extensions });
  const anchor = textStart(state, state.doc.line(1));
  return anchor ? EditorState.create({ doc, selection: { anchor }, extensions }) : state;
}
/** CodeMirror keeps line breaks as \n, whatever the saved text has. */
const same = (state: EditorState, text: string) =>
  state.doc.toString() === text.replace(/\r\n?/g, "\n");

const insertion = (state: EditorState, at: number, text: string, sources: PageSource[]) => {
  const insert = asParagraphs(state.doc.toString(), at, text);
  const end = at + insert.trimEnd().length;
  return state.update({
    changes: { from: at, insert },
    selection: EditorSelection.cursor(end),
    annotations: [withSources.of(sources), isolateHistory.of("full")],
    scrollIntoView: true,
    userEvent: "input.insert",
  });
};

const stateOf = (noteId: string) =>
  shown?.noteId === noteId ? shown.view.state : states.get(noteId);

setEditorLink({
  hasCaret: (noteId) => stateOf(noteId)?.field(placed) ?? false,
  clear: () => states.clear(),
  asker(inside) {
    const view = shown?.view;
    if (!view?.dom.contains(inside)) return;
    const { from, to } = view.state.selection.main;
    const span = trimmed(view.state.doc.toString(), { from, to });
    if (span.to > span.from) return () => openAskBox(view, span);
  },
  tick(note, at) {
    const state = states.get(note.id);
    // The page is only being read, but undo in the editor goes back over this too.
    if (!state || !same(state, note.body)) return;
    const lines = note.body.slice(0, at).replace(/\r\n?/g, "\n").length;
    const now = state.sliceDoc(lines, lines + 1);
    const changes = { from: lines, to: lines + 1, insert: now === " " ? "x" : " " };
    const annotations = isolateHistory.of("full");
    states.set(note.id, state.update({ changes, annotations, userEvent: "input.task" }).state);
  },
  insert(note, text, sources, where) {
    const live = shown?.noteId === note.id ? shown.view : null;
    const state = stateOf(note.id);
    if (!state || !same(state, withLatest(note).body)) return false;
    const body = state.doc.toString();
    const { from, to } = state.selection.main;
    const at = where === "end" ? body.length : paragraphEnd(body, trimmed(body, { from, to }).to);
    const tr = insertion(state, at, text, sources);
    if (live) live.dispatch(tr);
    else {
      states.set(note.id, tr.state);
      editPage(note, { body: tr.state.doc.toString() }, sources);
    }
    return true;
  },
});

/** The writing surface for one page at a time. It keeps each page's undo history. */
export function PageEditor(props: {
  note: Note;
  /** The source whose passage is showing. */
  active: string | null;
  onSource: (source: PageSource, marker: HTMLElement | null) => void;
  onOpenNote: (id: string) => void;
  onOpenUrl: (url: string) => void;
  onBuild: (attachment: ContextAttachment) => void;
  onEscape: () => boolean;
}) {
  let host!: HTMLDivElement;
  let view: EditorView | undefined;
  let noteId = "";

  const park = () => {
    if (view && noteId) states.set(noteId, view.state);
  };

  /** Puts the open page's own text, history and passages into the editor. */
  const turn = () => {
    const { id, body } = props.note;
    if (!view || noteId === id) return;
    park();
    const kept = states.get(id);
    noteId = id;
    shown = { view, noteId };
    view.setState(kept && same(kept, body) ? kept : create(body));
  };

  /** Puts a finished reply into the text. One undo takes it out again. */
  const use = (id: string, how: "replaced" | "inserted", body: string, sources: PageSource[]) => {
    if (!view) return;
    const place = askedAt(view.state, id);
    if (!place) return;
    if (how === "replaced") {
      if (!place.found) return;
      view.dispatch({
        changes: { from: place.from, to: place.to, insert: body },
        selection: { anchor: place.from + body.length },
        annotations: [withSources.of(sources), isolateHistory.of("full")],
        scrollIntoView: true,
        userEvent: "input.replace",
      });
    } else {
      const at = paragraphEnd(view.state.doc.toString(), place.to);
      view.dispatch(insertion(view.state, at, body, sources));
    }
    void settle(id, how);
    view.focus();
  };

  const page: PageHost = {
    note: () => props.note,
    others: () => {
      const here = props.note.notebookId;
      const books = new Map(notebooks.map((b) => [b.id, nameOf(b)]));
      // What was typed as a title a moment ago is not on the cards yet.
      const open = new Map(pages.map((p) => [p.id, p]));
      return cards
        .filter((c) => c.id !== props.note.id && !c.template)
        .sort((a, b) => Number(b.notebookId === here) - Number(a.notebookId === here))
        .map((c) => {
          const title = nameOf(open.get(c.id) ?? c);
          return { id: c.id, title, from: books.get(c.notebookId) ?? "" };
        });
    },
    makePage: async (title) => {
      const { workspaceId, notebookId } = props.note;
      return createPage({ workspaceId, notebookId, title }).catch((cause) => {
        tell(cause, "The page could not be made.");
        return null;
      });
    },
    templates: () =>
      isTemplate(props.note.id)
        ? []
        : templatesIn(props.note.notebookId).map((c) => ({ id: c.id, title: nameOf(c) })),
    fromTemplate: async (id) => {
      const { workspaceId, notebookId, title } = props.note;
      try {
        return filled(await templateText(workspaceId, notebookId, id), title);
      } catch (cause) {
        tell(cause, "The template could not be read.");
        return null;
      }
    },
    tags: () => allTags().map((t) => t.name),
    openTag: (name) => showTag(name),
    change: (body, added) => editPage(props.note, { body }, added),
    openSource: (id, marker) => {
      const source = props.note.sources.find((s) => s.id === id);
      if (source) props.onSource(source, marker);
    },
    openNote: (id) => props.onOpenNote(id),
    openUrl: (url) => props.onOpenUrl(url),
    ask: (from, action, span, text) => {
      const original = from.state.sliceDoc(span.from, span.to);
      const id = startAsk(props.note, action, original, text);
      // The passage is marked from here on. A selection would also paint the reply under it.
      from.dispatch({
        selection: { anchor: span.to },
        effects: placeAsk.of({ id, original, ...span }),
      });
    },
    build: (passage) => props.onBuild(partOf(props.note, passage)),
    proposal: (id, into, from) =>
      render(
        () => (
          <PageProposal
            id={id}
            note={props.note}
            onUse={(how, body, sources) => use(id, how, body, sources)}
            onDismiss={() => {
              void settle(id, "dismissed");
              from.focus();
            }}
            onSource={props.onSource}
            onOpenNote={props.onOpenNote}
            onOpenUrl={props.onOpenUrl}
            onBuild={props.onBuild}
          />
        ),
        into,
      ),
    escape: () => props.onEscape(),
  };

  onMount(() => {
    const pane = host.closest(".notebook") ?? document.body;
    pane.append(layer);
    view = new EditorView({ parent: host });
    setHost(view, page);
    turn();
  });
  // Effects run in an order that changes with use, and all of those below write to the open page.
  // A computation comes before every effect, so none of them can still find the page before.
  createComputed(on(() => props.note.id, turn, { defer: true }));
  onCleanup(() => {
    park();
    if (shown?.view === view) shown = null;
    view?.destroy();
    layer.remove();
  });

  createEffect(() => {
    const { body } = props.note;
    if (!view || same(view.state, body)) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: body },
      annotations: fromOutside.of(true),
    });
  });
  createEffect(() => {
    props.note.id;
    const titles = new Map([...cards, ...pages].map((p) => [p.id, nameOf(p)]));
    const named = writing().citations === "titles";
    const data = { sources: [...props.note.sources], titles, active: props.active, named };
    view?.dispatch({ effects: setPageData.of(data) });
  });
  createEffect(() => {
    const { id } = props.note;
    adoptRuns(id);
    const list = openAsks(id).map((a) => ({ id: a.id, original: a.original }));
    untrack(() => view?.dispatch({ effects: showAsks.of(list) }));
  });

  return <div class="nb-editor" ref={host} />;
}

/** For tests: the live editor. */
export const liveEditor = () => shown?.view ?? null;
