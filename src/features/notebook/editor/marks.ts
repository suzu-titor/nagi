/** Makes Markdown calm to look at while it stays Markdown underneath. */
import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, type Range, RangeSet } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { CITE, PAGE_LINK, sourceTitle } from "../cite";
import { hostOf, pageData, setPageData } from "./state";

const styles = HighlightStyle.define([
  { tag: t.heading1, fontSize: "19px", fontWeight: "600", lineHeight: "1.35" },
  { tag: t.heading2, fontSize: "16px", fontWeight: "600" },
  { tag: [t.heading3, t.heading4, t.heading5, t.heading6], fontWeight: "600" },
  { tag: t.strong, fontWeight: "600" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.monospace, fontFamily: "var(--font-code)", fontSize: "0.88em" },
  { tag: t.link, textDecoration: "underline", textUnderlineOffset: "3px" },
  { tag: t.url, color: "var(--ink-3)" },
  // Last, so a heading's # is as quiet as any other mark.
  { tag: [t.processingInstruction, t.contentSeparator], color: "var(--ink-3)", fontWeight: "400" },
]);

/** Gives the marker the look it has in a reply. */
function dressed(marker: HTMLElement): HTMLElement {
  const wrap = document.createElement("span");
  wrap.className = "md nb-inline";
  wrap.append(marker);
  return wrap;
}

function button(className: string, text: string, label: string): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  // Reached with Ctrl+Enter from the text, and from the list of sources.
  el.tabIndex = -1;
  el.className = className;
  el.textContent = text;
  el.title = label;
  // The caret stays where it was.
  el.onmousedown = (e) => e.preventDefault();
  return el;
}

class Marker extends WidgetType {
  constructor(
    readonly id: string,
    readonly number: number | undefined,
    readonly label: string,
    readonly active: boolean,
  ) {
    super();
  }
  override eq(o: Marker): boolean {
    return (
      o.id === this.id &&
      o.number === this.number &&
      o.label === this.label &&
      o.active === this.active
    );
  }
  override toDOM(view: EditorView): HTMLElement {
    if (!this.number) {
      const gone = document.createElement("span");
      gone.className = "md-cite-missing";
      gone.textContent = "source missing";
      gone.title = "This page has no such source";
      return dressed(gone);
    }
    const el = button("md-cite", String(this.number), this.label);
    el.setAttribute("aria-label", `Source ${this.number}: ${this.label}`);
    if (this.active) {
      el.dataset.open = "";
      el.setAttribute("aria-expanded", "true");
    }
    el.onclick = () => hostOf(view)?.openSource(this.id, el);
    return dressed(el);
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

class PageLink extends WidgetType {
  constructor(
    readonly id: string,
    readonly title: string,
  ) {
    super();
  }
  override eq(o: PageLink): boolean {
    return o.id === this.id && o.title === this.title;
  }
  override toDOM(view: EditorView): HTMLElement {
    const el = button("nb-link", this.title, `Open “${this.title}”`);
    el.onclick = () => hostOf(view)?.openNote(this.id);
    return el;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

const inCode = (state: EditorState, at: number) => {
  for (let n = syntaxTree(state).resolveInner(at, 1); n.parent; n = n.parent) {
    if (/Code/.test(n.name)) return true;
  }
  return false;
};

/** Every citation and page link between two positions. */
function references(state: EditorState, from: number, to: number) {
  const text = state.sliceDoc(from, to);
  const { sources, titles, active, numbers } = state.field(pageData);
  const found: { from: number; to: number; id: string; widget: WidgetType }[] = [];
  const add = (m: RegExpMatchArray, id: string, widget: WidgetType) => {
    const at = from + (m.index ?? 0);
    if (!inCode(state, at)) found.push({ from: at, to: at + m[0].length, id, widget });
  };
  for (const m of text.matchAll(CITE)) {
    const id = m[1] as string;
    const source = sources.find((s) => s.id === id);
    const label = source ? sourceTitle(source) : "";
    add(m, id, new Marker(id, numbers.get(id), label, active === id));
  }
  for (const m of text.matchAll(PAGE_LINK)) {
    const id = m[2] as string;
    add(m, id, new PageLink(id, titles.get(id)?.trim() || (m[1] as string) || "Untitled"));
  }
  return found;
}

/** Holds a marker on the line of the word it follows. CodeMirror allows a break there. */
const together = Decoration.mark({ class: "nb-together", inclusiveEnd: true });
const LAST_WORD = /[^\s[]{0,24}(?:\[\^[a-z0-9]{6,12}\])*$/;

const quote = Decoration.line({ class: "nb-quote" });
const code = Decoration.line({ class: "nb-code" });

function lines(view: EditorView): DecorationSet {
  const out: Range<Decoration>[] = [];
  const { doc } = view.state;
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter: (node) => {
        const kind = node.name === "Blockquote" ? quote : node.name === "FencedCode" ? code : null;
        if (!kind) return true;
        const last = doc.lineAt(Math.min(node.to, to)).number;
        for (let n = doc.lineAt(Math.max(node.from, from)).number; n <= last; n += 1) {
          out.push(kind.range(doc.line(n).from));
        }
        return false;
      },
    });
  }
  return Decoration.set(out, true);
}

const stale = (u: ViewUpdate) =>
  u.docChanged ||
  u.viewportChanged ||
  syntaxTree(u.startState) !== syntaxTree(u.state) ||
  u.transactions.some((tr) => tr.effects.some((e) => e.is(setPageData)));

const lineStyles = ViewPlugin.fromClass(
  class {
    all: DecorationSet;
    constructor(view: EditorView) {
      this.all = lines(view);
    }
    update(u: ViewUpdate) {
      if (stale(u)) this.all = lines(u.view);
    }
  },
  { decorations: (p) => p.all },
);

const inline = ViewPlugin.fromClass(
  class {
    widgets: DecorationSet = Decoration.none;
    kept: DecorationSet = Decoration.none;
    constructor(view: EditorView) {
      this.build(view);
    }
    update(u: ViewUpdate) {
      if (stale(u)) this.build(u.view);
    }
    build({ state, visibleRanges }: EditorView) {
      const all = visibleRanges.flatMap(({ from, to }) => references(state, from, to));
      this.widgets = Decoration.set(
        all.map((r) => Decoration.replace({ widget: r.widget }).range(r.from, r.to)),
        true,
      );
      this.kept = Decoration.set(
        all.flatMap((r) => {
          if (!(r.widget instanceof Marker)) return [];
          const before = state.sliceDoc(state.doc.lineAt(r.from).from, r.from);
          const word = LAST_WORD.exec(before)?.[0].length ?? 0;
          return [together.range(r.from - word, r.to)];
        }),
        true,
      );
    }
  },
  {
    provide: (p) => [
      // In this order, so the wrapper goes around the marker too.
      EditorView.decorations.of((v) => v.plugin(p)?.widgets ?? Decoration.none),
      EditorView.decorations.of((v) => v.plugin(p)?.kept ?? Decoration.none),
      // The caret steps over a marker, and Backspace takes all of it.
      EditorView.atomicRanges.of((v) => v.plugin(p)?.widgets ?? RangeSet.empty),
    ],
  },
);

/** Opens the marker or page link that the caret touches. */
export function openAtCaret(view: EditorView): boolean {
  const { head } = view.state.selection.main;
  const line = view.state.doc.lineAt(head);
  const here = references(view.state, line.from, line.to).find(
    (r) => r.from <= head && r.to >= head,
  );
  if (!here) return false;
  if (here.widget instanceof Marker) {
    if (here.widget.number) hostOf(view)?.openSource(here.id, null);
  } else hostOf(view)?.openNote(here.id);
  return true;
}

export const marks: Extension = [syntaxHighlighting(styles), lineStyles, inline];
