import { indentWithTab } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { basicSetup } from "codemirror";
import { createEffect, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { session } from "../../lib/app-state";
import {
  buffers,
  closeFile,
  edit,
  jumpTarget,
  loadFile,
  openError,
  openFile,
  refreshOpenFiles,
  save,
  setJumpTarget,
  settleConflict,
} from "./editor-state";

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: "var(--code-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--code-string)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--code-number)" },
  { tag: [t.comment, t.meta], color: "var(--ink-3)", fontStyle: "italic" },
  { tag: [t.typeName, t.className, t.tagName], color: "var(--code-type)" },
  { tag: [t.function(t.variableName), t.attributeName], color: "var(--code-name)" },
  { tag: t.heading, fontWeight: "600" },
  { tag: t.link, textDecoration: "underline" },
]);

function language(path: string): Extension {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (/^[cm]?[jt]sx?$/.test(ext)) {
    return javascript({ typescript: ext.includes("t"), jsx: ext.endsWith("x") });
  }
  const known: Record<string, () => Extension> = {
    css,
    html,
    htm: html,
    svg: html,
    json,
    md: markdown,
    py: python,
    rs: rust,
  };
  return known[ext]?.() ?? [];
}

/* The search bar's own words are in lower case, unlike the rest of Nagi. */
const words = EditorState.phrases.of({
  next: "Next",
  previous: "Previous",
  all: "Select all",
  "match case": "Match case",
  regexp: "Regular expression",
  "by word": "Whole words",
  replace: "Replace",
  "replace all": "Replace all",
});

const name = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export function EditorPane() {
  let host!: HTMLDivElement;
  let view: EditorView | undefined;
  let shown: string | undefined;
  const states = new Map<string, EditorState>();
  const wrap = new Compartment();
  const [closing, setClosing] = createSignal<string | null>(null);

  const create = (path: string, text: string) =>
    EditorState.create({
      doc: text,
      extensions: [
        basicSetup,
        words,
        keymap.of([
          indentWithTab,
          {
            key: "Mod-s",
            preventDefault: true,
            run: () => {
              void save(path);
              return true;
            },
          },
        ]),
        language(path),
        syntaxHighlighting(highlight),
        wrap.of(path.endsWith(".md") ? EditorView.lineWrapping : []),
        EditorView.contentAttributes.of({ "aria-label": `Editing ${path}` }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) edit(path, u.state.doc.toString());
        }),
      ],
    });

  onMount(() => {
    view = new EditorView({ parent: host });
    window.addEventListener("focus", refreshOpenFiles);
  });
  onCleanup(() => {
    window.removeEventListener("focus", refreshOpenFiles);
    view?.destroy();
  });

  createEffect(() => {
    const path = session.activeFile;
    if (path) void loadFile(path);
  });
  createEffect(() => {
    const path = session.activeFile;
    const buffer = path ? buffers[path] : undefined;
    if (!view || !path || !buffer) return;
    const text = buffer.text;
    if (shown !== path) {
      if (shown && buffers[shown]) states.set(shown, view.state);
      shown = path;
      view.setState(states.get(path) ?? create(path, text));
    }
    if (view.state.doc.toString() !== text) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    }
    const target = jumpTarget();
    if (target && target.path === path) {
      const lineNo = Math.min(view.state.doc.lines, Math.max(1, target.line));
      const line = view.state.doc.line(lineNo);
      view.dispatch({
        selection: { anchor: line.from },
        effects: EditorView.scrollIntoView(line.from, { y: "center" }),
      });
      view.focus();
      setJumpTarget(null);
    }
  });

  const active = () => (session.activeFile ? buffers[session.activeFile] : undefined);
  const requestClose = (path: string) => {
    if (buffers[path] && buffers[path].state !== "clean") setClosing(path);
    else {
      states.delete(path);
      closeFile(path);
    }
  };

  return (
    <section class="build-editor" aria-label="Editor">
      <div class="build-tabs" role="tablist" aria-label="Open files">
        <For each={session.openFiles}>
          {(path) => (
            <div class="build-tab" data-active={session.activeFile === path}>
              <button
                type="button"
                role="tab"
                aria-selected={session.activeFile === path}
                title={path}
                onClick={() => openFile(path)}
              >
                {name(path)}
                <Show when={buffers[path] && buffers[path].state !== "clean"}>
                  <span class="build-dot" role="img" aria-label="Unsaved" />
                </Show>
              </button>
              <button
                type="button"
                class="build-x"
                aria-label={`Close ${name(path)}`}
                onClick={() => requestClose(path)}
              >
                <svg viewBox="0 0 12 12" aria-hidden="true">
                  <path d="m3 3 6 6M9 3 3 9" />
                </svg>
              </button>
            </div>
          )}
        </For>
      </div>
      <Show when={closing()}>
        {(path) => (
          <div class="build-notice" role="alert">
            <span>{name(path())} has unsaved changes.</span>
            <button type="button" class="build-link" onClick={() => setClosing(null)}>
              Keep editing
            </button>
            <button
              type="button"
              class="build-link"
              onClick={() => {
                states.delete(path());
                closeFile(path());
                setClosing(null);
              }}
            >
              Discard changes
            </button>
          </div>
        )}
      </Show>
      <Show when={active()?.state === "conflict"}>
        <div class="build-notice" role="alert">
          <span>This file changed on disk while you were editing it.</span>
          <button
            type="button"
            class="build-link"
            onClick={() => void settleConflict(active()?.path ?? "", "mine")}
          >
            Save my version
          </button>
          <button
            type="button"
            class="build-link"
            onClick={() => void settleConflict(active()?.path ?? "", "disk")}
          >
            Use the version on disk
          </button>
        </div>
      </Show>
      <Show when={active()?.state === "failed"}>
        <div class="build-notice" role="alert">
          <span>Couldn't save. {active()?.message} Your text is still here.</span>
          <button type="button" class="build-link" onClick={() => void save(active()?.path ?? "")}>
            Try again
          </button>
        </div>
      </Show>
      <Show when={openError()}>
        <div class="build-notice" role="alert">
          {openError()}
        </div>
      </Show>
      <div ref={host} class="build-code" hidden={!active()} />
      <Show when={!session.activeFile}>
        <div class="build-empty">Choose a file to start editing.</div>
      </Show>
    </section>
  );
}
