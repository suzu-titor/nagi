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
import {
  createEffect,
  createResource,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { session, workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { Button, Icon } from "../../ui";
import { MarkdownText } from "../markdown";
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

const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|ico)$/i;
const MARKDOWN_RE = /\.(md|markdown|mdx)$/i;
const isImageFile = (path: string | null | undefined) => Boolean(path && IMAGE_RE.test(path));
const isMarkdownFile = (path: string | null | undefined) => Boolean(path && MARKDOWN_RE.test(path));
const formatBytes = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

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
  const [mdPreview, setMdPreview] = createSignal(false);
  const [wrapping, setWrapping] = createSignal(false);
  const [imgActual, setImgActual] = createSignal(false);
  const [imgDims, setImgDims] = createSignal<{ w: number; h: number } | null>(null);

  const [imageData] = createResource(
    () => {
      const path = session.activeFile;
      const wid = workspace()?.id;
      return wid && path && isImageFile(path) ? { workspaceId: wid, path } : null;
    },
    async ({ workspaceId, path }) => call("file_read_image", { workspaceId, path }),
  );

  const toggleWrap = () => {
    const next = !wrapping();
    setWrapping(next);
    if (view) {
      view.dispatch({ effects: wrap.reconfigure(next ? EditorView.lineWrapping : []) });
    }
  };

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
          {
            key: "Alt-z",
            preventDefault: true,
            run: () => {
              toggleWrap();
              return true;
            },
          },
        ]),
        language(path),
        syntaxHighlighting(highlight),
        wrap.of(isMarkdownFile(path) || wrapping() ? EditorView.lineWrapping : []),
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
    setImgDims(null);
    setImgActual(false);
    if (!isMarkdownFile(path)) setMdPreview(false);
    if (path && !isImageFile(path)) void loadFile(path);
  });
  createEffect(() => {
    const path = session.activeFile;
    if (!path || isImageFile(path)) return;
    const buffer = buffers[path];
    if (!view || !buffer) return;
    const text = buffer.text;
    if (shown !== path) {
      if (shown && buffers[shown]) states.set(shown, view.state);
      shown = path;
      const shouldWrap = isMarkdownFile(path) || wrapping();
      setWrapping(shouldWrap);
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
        <span class="build-tabs-grow" />
        <Show when={isMarkdownFile(session.activeFile) && active()}>
          <Button
            kind="quiet"
            data-size="small"
            icon={mdPreview() ? "edit" : "eye"}
            onClick={() => setMdPreview((v) => !v)}
          >
            {mdPreview() ? "Edit" : "Preview"}
          </Button>
        </Show>
        <Show
          when={session.activeFile && !isImageFile(session.activeFile) && !mdPreview() && active()}
        >
          <Button
            kind="quiet"
            data-size="small"
            icon="wrap"
            title="Toggle word wrap (Alt+Z)"
            onClick={toggleWrap}
          >
            {wrapping() ? "No wrap" : "Wrap"}
          </Button>
        </Show>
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
      <Show when={openError() && !isImageFile(session.activeFile)}>
        <div class="build-notice" role="alert">
          {openError()}
        </div>
      </Show>
      <Show when={isImageFile(session.activeFile)}>
        <div class="build-image-pane">
          <Show
            when={!imageData.loading}
            fallback={<div class="build-empty">Loading picture…</div>}
          >
            <Show
              when={!imageData.error && imageData()}
              fallback={
                <div class="build-notice" role="alert">
                  {imageData.error instanceof Error
                    ? imageData.error.message
                    : "Could not load this image."}
                </div>
              }
            >
              {(img) => (
                <>
                  <div class="build-image-bar">
                    <span class="build-image-meta">
                      <Icon name="file" size={13} />
                      <span>{name(img().path)}</span>
                      <Show when={imgDims()}>
                        {(d) => (
                          <span>
                            {d().w} × {d().h}
                          </span>
                        )}
                      </Show>
                      <span>{formatBytes(img().bytes)}</span>
                    </span>
                    <Button kind="quiet" data-size="small" onClick={() => setImgActual((v) => !v)}>
                      {imgActual() ? "Fit to pane" : "Actual size"}
                    </Button>
                  </div>
                  <div class="build-image-stage" data-actual={imgActual() ? "" : undefined}>
                    <img
                      src={img().dataUrl}
                      alt={img().path}
                      onLoad={(e) =>
                        setImgDims({
                          w: e.currentTarget.naturalWidth,
                          h: e.currentTarget.naturalHeight,
                        })
                      }
                    />
                  </div>
                </>
              )}
            </Show>
          </Show>
        </div>
      </Show>
      <Show when={mdPreview() && active()}>
        {(buf) => (
          <div class="build-md-preview">
            <MarkdownText
              class="build-md-body"
              source={buf().text}
              code
              onOpenUrl={(url) =>
                window.dispatchEvent(new CustomEvent("nagi:build-open-url", { detail: { url } }))
              }
            />
          </div>
        )}
      </Show>
      <div
        ref={host}
        class="build-code"
        hidden={!active() || isImageFile(session.activeFile) || mdPreview()}
      />
      <Show when={!session.activeFile}>
        <div class="build-empty">Choose a file to start editing.</div>
      </Show>
    </section>
  );
}
