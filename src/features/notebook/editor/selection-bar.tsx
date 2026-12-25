/** A small bar by the selected text. It is there only while something is selected. */
import { type EditorState, type Extension, StateEffect, StateField } from "@codemirror/state";
import { EditorView, showTooltip, type Tooltip } from "@codemirror/view";
import { createSignal, createUniqueId, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { keysOf } from "../../shell/shortcuts";
import { recipient } from "../asks";
import { paragraphAround, type Span, trimmed } from "../passage";
import type { Action } from "../requests";
import { hostOf } from "./state";

/** One word each, so the bar stays short over the text. Their full names are for everyone who hovers or listens. */
const ACTIONS: { action: Exclude<Action, "ask">; word: string; label: string }[] = [
  { action: "rewrite", word: "Rewrite", label: "Rewrite" },
  { action: "explain", word: "Explain", label: "Explain" },
  { action: "summary", word: "Summarize", label: "Summarize" },
  { action: "brief", word: "Brief", label: "Turn into a brief" },
];

function Bar(props: { view: EditorView; span: Span; asking: boolean }) {
  const [asking, setAsking] = createSignal(props.asking);
  const [text, setText] = createSignal("");
  const whole = () => props.span.from === props.span.to;
  const passage = () => props.view.state.sliceDoc(props.span.from, props.span.to);
  const leave = () => {
    closeBar(props.view);
    props.view.focus();
  };
  const run = (action: Action) => {
    if (action === "ask" && !text().trim()) return;
    const { view, span } = props;
    leave();
    hostOf(view)?.ask(view, action, span, text().trim());
  };
  let field: HTMLInputElement | undefined;
  let root!: HTMLDivElement;
  const to = createUniqueId();
  return (
    <div
      ref={root}
      class="nb-bar"
      role="toolbar"
      aria-label={whole() ? "Ask about this page" : "Selected text"}
      aria-describedby={recipient() ? to : undefined}
      data-asking={asking() ? "" : undefined}
      onKeyDown={(e) => {
        if (e.key === "Escape") leave();
        else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          if (e.target === field) return;
          const all = [...root.querySelectorAll("button")];
          const step = e.key === "ArrowRight" ? 1 : -1;
          const at = all.indexOf(e.target as HTMLButtonElement) + step;
          all[(at + all.length) % all.length]?.focus();
        } else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <Show
        when={asking()}
        fallback={
          <button
            type="button"
            aria-label="Ask Nagi"
            title={withAskKeys("Ask Nagi")}
            onClick={() => {
              setAsking(true);
              field?.focus();
            }}
          >
            Ask
          </button>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run("ask");
          }}
        >
          <input
            ref={field}
            type="text"
            aria-label={whole() ? "Your question about this page" : "Your question about this part"}
            placeholder={whole() ? "Ask about this page" : "Ask about this part"}
            value={text()}
            onInput={(e) => setText(e.currentTarget.value)}
          />
          <button type="submit" disabled={!text().trim()}>
            Ask
          </button>
        </form>
      </Show>
      <Show when={!whole()}>
        <For each={ACTIONS}>
          {(a) => (
            <button
              type="button"
              aria-label={a.label}
              title={a.word === a.label ? undefined : a.label}
              onClick={() => run(a.action)}
            >
              {a.word}
            </button>
          )}
        </For>
        <button
          type="button"
          aria-label="Build from this"
          title="Build from this. Puts this part into an unsent build request"
          onClick={() => {
            const part = passage();
            closeBar(props.view);
            hostOf(props.view)?.build(part);
          }}
        >
          Build
        </button>
      </Show>
      <Show when={recipient()}>
        {(name) => (
          <span id={to} class="nb-bar-to">
            Goes to {name()}
          </span>
        )}
      </Show>
    </div>
  );
}

const setBar = StateEffect.define<{ span: Span; asking: boolean } | null>();
/** The mouse went down in the text, or up again. */
export const pointer = StateEffect.define<boolean>();

const tooltip = (span: Span, asking: boolean): Tooltip => ({
  pos: span.from,
  end: span.to,
  above: true,
  create(view) {
    const dom = document.createElement("div");
    dom.className = "nb-bar-place";
    const dispose = render(() => <Bar view={view} span={span} asking={asking} />, dom);
    return {
      dom,
      offset: { x: 0, y: 4 },
      mount: () => dom.querySelector("input")?.focus(),
      destroy: dispose,
    };
  },
});

const selected = (state: EditorState): Span => {
  const { from, to } = state.selection.main;
  return trimmed(state.doc.toString(), { from, to });
};

const barField = StateField.define<{ down: boolean; tip: Tooltip | null }>({
  create: () => ({ down: false, tip: null }),
  update(value, tr) {
    let { down, tip } = value;
    const forSelection = () => {
      const span = selected(tr.state);
      return span.to > span.from ? tooltip(span, false) : null;
    };
    if (tr.docChanged) tip = null;
    else if (tr.selection) tip = down ? null : forSelection();
    for (const e of tr.effects) {
      if (e.is(setBar)) tip = e.value && tooltip(e.value.span, e.value.asking);
      if (e.is(pointer)) {
        // While the mouse is still selecting, a bar would only be in the way.
        if (down && !e.value) tip = forSelection();
        down = e.value;
      }
    }
    return down === value.down && tip === value.tip ? value : { down, tip };
  },
  provide: (f) => showTooltip.from(f, (v) => v.tip),
});

export function closeBar(view: EditorView): boolean {
  if (!view.state.field(barField).tip) return false;
  view.dispatch({ effects: setBar.of(null) });
  return true;
}

function withAskKeys(label: string): string {
  const keys = keysOf("ask");
  return keys ? `${label} (${keys})` : label;
}

/** Opens the one-line question box. An empty span asks about the whole page. */
export function openAskBox(view: EditorView, span: Span): void {
  view.dispatch({ effects: setBar.of({ span, asking: true }) });
}

/** The ask keys: the selection, or else the paragraph with the caret, or else the page. */
export function askHere(view: EditorView): boolean {
  let span = selected(view.state);
  if (span.from === span.to) {
    const text = view.state.doc.toString();
    const around = trimmed(text, paragraphAround(text, span.from));
    if (around.to > around.from) {
      span = around;
      view.dispatch({ selection: { anchor: span.from, head: span.to } });
    }
  }
  openAskBox(view, span);
  return true;
}

export const selectionBar: Extension = [
  barField,
  EditorView.domEventHandlers({
    pointerdown(event, view) {
      if (event.button !== 0) return;
      view.dispatch({ effects: pointer.of(true) });
      const up = () => {
        removeEventListener("pointerup", up, true);
        removeEventListener("pointercancel", up, true);
        // After the editor has taken the final selection.
        setTimeout(() => view.dispatch({ effects: pointer.of(false) }));
      };
      addEventListener("pointerup", up, true);
      addEventListener("pointercancel", up, true);
    },
  }),
  EditorView.updateListener.of((u) => {
    if (!u.focusChanged || u.view.hasFocus) return;
    setTimeout(() => {
      const now = document.activeElement;
      const inside = now instanceof Element && now.closest(".nb-bar");
      if (!inside && !u.view.hasFocus && now !== document.body) closeBar(u.view);
    });
  }),
];
