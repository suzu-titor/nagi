/** Makes Markdown calm to look at while it stays Markdown underneath. */
import {
  deleteMarkupBackward,
  insertNewlineContinueMarkupCommand,
  markdown,
  markdownLanguage,
} from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  type Extension,
  Prec,
  type Range,
  RangeSet,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { CALLOUT } from "../callouts";
import { CITE, PAGE_LINK, shortTitle, sourceTitle } from "../cite";
import { tagsIn } from "../tags";
import { callouts, changeCallout } from "./blocks";
import { places } from "./places";
import { hostOf, pageData, setPageData } from "./state";
import { released, tables } from "./tables";
import { taskOf, tasks, taskText, tickHere } from "./tasks";

/** A paragraph is read in parts of about this many characters. */
const PART = 2_000;

/**
 * Every key reads the paragraph around it again. One without an end, such as a pasted log,
 * took a long time each time, so a long one is read in parts. The text stays as it is.
 */
const language = markdown({
  base: markdownLanguage,
  addKeymap: false,
  extensions: {
    parseBlock: [
      {
        name: "LongParagraph",
        endLeaf: (_, _line, leaf) => leaf.content.length > PART,
      },
    ],
  },
});

const listKeys = Prec.high(
  keymap.of([
    // An empty item ends the list at once, also when it is only the second one.
    { key: "Enter", run: insertNewlineContinueMarkupCommand({ nonTightLists: false }) },
    { key: "Backspace", run: deleteMarkupBackward },
  ]),
);

const styles = HighlightStyle.define([
  {
    tag: t.heading1,
    fontSize: "calc(19px * var(--text-scale, 1))",
    fontWeight: "600",
    lineHeight: "1.35",
  },
  { tag: t.heading2, fontSize: "calc(16px * var(--text-scale, 1))", fontWeight: "600" },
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
    readonly named: boolean,
  ) {
    super();
  }
  override eq(o: Marker): boolean {
    return (
      o.id === this.id &&
      o.number === this.number &&
      o.label === this.label &&
      o.active === this.active &&
      o.named === this.named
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
    const el = this.named
      ? button("md-cite md-cite-named", shortTitle(this.label), this.label)
      : button("md-cite", String(this.number), this.label);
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

export const inCode = (state: EditorState, at: number) => {
  for (let n = syntaxTree(state).resolveInner(at, 1); n.parent; n = n.parent) {
    if (/Code/.test(n.name)) return true;
  }
  return false;
};

/** Every citation and page link between two positions. */
function references(state: EditorState, from: number, to: number) {
  const text = state.sliceDoc(from, to);
  const { sources, titles, active, named, numbers } = state.field(pageData);
  const found: { from: number; to: number; id: string; widget: WidgetType }[] = [];
  const add = (m: RegExpMatchArray, id: string, widget: WidgetType) => {
    const at = from + (m.index ?? 0);
    if (!inCode(state, at)) found.push({ from: at, to: at + m[0].length, id, widget });
  };
  for (const m of text.matchAll(CITE)) {
    const id = m[1] as string;
    const source = sources.find((s) => s.id === id);
    const label = source ? sourceTitle(source) : "";
    add(m, id, new Marker(id, numbers.get(id), label, active === id, named));
  }
  for (const m of text.matchAll(PAGE_LINK)) {
    const id = m[2] as string;
    // The words someone chose stay as they are. Without any it says what the page is called.
    const words = (m[1] as string).trim() || titles.get(id)?.trim();
    add(m, id, new PageLink(id, words || "Untitled"));
  }
  return found;
}

/** Holds a marker on the line of the word it follows. CodeMirror allows a break there. */
const together = Decoration.mark({ class: "nb-together", inclusiveEnd: true });
const LAST_WORD = /[^\s[]{0,24}(?:\[\^[a-z0-9]{6,12}\])*$/;

const quote = Decoration.line({ class: "nb-quote" });
const code = Decoration.line({ class: "nb-code" });
const hidden = Decoration.replace({});

class Bullet extends WidgetType {
  override eq(): boolean {
    return true;
  }
  override toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "nb-bullet";
    el.setAttribute("aria-hidden", "true");
    el.textContent = "•";
    return el;
  }
}
const bullet = Decoration.replace({ widget: new Bullet() });

class Rule extends WidgetType {
  override eq(): boolean {
    return true;
  }
  override toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "nb-divider";
    return el;
  }
}
const divider = Decoration.replace({ widget: new Rule() });

/** Lines touched by the selection, or by the caret while the editor holds the keyboard. */
function activeLines(view: EditorView): Set<number> {
  const out = new Set<number>();
  // The ask bar takes the keyboard. The passage it is about stays as it was.
  if (!view.hasFocus && view.state.selection.main.empty) return out;
  const { doc, selection } = view.state;
  for (const range of selection.ranges) {
    const first = doc.lineAt(range.from).number;
    const last = doc.lineAt(range.to).number;
    for (let n = first; n <= last; n += 1) out.add(n);
  }
  return out;
}

/** Emphasis right next to a letter or digit, which is more often a sum or a formula. */
const insideWord = (doc: Text, { name, from, to }: { name: string; from: number; to: number }) =>
  name === "Emphasis" &&
  /[a-z\d]/i.test(doc.sliceString(from - 1, from) + doc.sliceString(to, to + 1));

/** Hides Markdown syntax marks on lines without the caret; the document itself never changes. */
function quietMarks(view: EditorView, active: ReadonlySet<number>): DecorationSet {
  const { doc } = view.state;
  const found: { from: number; to: number; deco: Decoration }[] = [];
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter: (node) => {
        const line = doc.lineAt(node.from);
        if (active.has(line.number)) return true;
        if (node.name === "HeaderMark" && node.node.parent?.name.startsWith("ATXHeading")) {
          const leading = doc.sliceString(line.from, node.from).trim() === "";
          if (leading) {
            const end = doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
            if (end < line.to) found.push({ from: node.from, to: end, deco: hidden });
          } else {
            const start =
              node.from > line.from && doc.sliceString(node.from - 1, node.from) === " "
                ? node.from - 1
                : node.from;
            found.push({ from: start, to: node.to, deco: hidden });
          }
          return false;
        }
        if (node.name === "EmphasisMark" || node.name === "StrikethroughMark") {
          // Without its marks, 2*3*4 would read as 234.
          if (node.node.parent && insideWord(doc, node.node.parent)) return false;
          found.push({ from: node.from, to: node.to, deco: hidden });
          return false;
        }
        if (node.name === "CodeMark" && node.node.parent?.name === "InlineCode") {
          found.push({ from: node.from, to: node.to, deco: hidden });
          return false;
        }
        if (node.name === "HorizontalRule") {
          found.push({ from: node.from, to: node.to, deco: divider });
          return false;
        }
        if (node.name === "ListMark") {
          const item = node.node.parent;
          if (item && taskOf(view.state, item)) return false;
          const raw = doc.sliceString(node.from, node.to);
          if (raw === "-" || raw === "*" || raw === "+") {
            found.push({ from: node.from, to: node.to, deco: bullet });
          }
          return false;
        }
        if (node.name === "QuoteMark") {
          const end = doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
          if (end < line.to) found.push({ from: node.from, to: end, deco: hidden });
          return false;
        }
        return true;
      },
    });
  }
  found.sort((a, b) => a.from - b.from || a.to - b.to);
  const out: Range<Decoration>[] = [];
  let end = -1;
  for (const item of found) {
    if (item.from < end || item.from >= item.to) continue;
    out.push(item.deco.range(item.from, item.to));
    end = item.to;
  }
  return Decoration.set(out, true);
}

/** About as long as the second click of a double click takes. */
const SECOND_CLICK = 300;

/**
 * Marks that come back move the text beside them. Under a mouse button that is down, a click
 * would select what moved past it, and the next key would replace that. So they wait for it.
 */
const hiddenMarks = ViewPlugin.fromClass(
  class {
    all: DecorationSet;
    /** The lines whose marks show. */
    open: ReadonlySet<number>;
    pressed = false;
    timer: ReturnType<typeof setTimeout> | undefined;
    constructor(readonly view: EditorView) {
      this.open = activeLines(view);
      this.all = quietMarks(view, this.open);
    }
    update(u: ViewUpdate) {
      if (u.docChanged) this.pressed = false;
      const moved =
        u.selectionSet ||
        u.focusChanged ||
        u.transactions.some((tr) => tr.effects.some((e) => e.is(released)));
      if (!stale(u) && (this.pressed || !moved)) return;
      if (!this.pressed) this.open = activeLines(u.view);
      this.all = quietMarks(u.view, this.open);
    }
    press() {
      clearTimeout(this.timer);
      this.pressed = true;
      const page = this.view.dom.ownerDocument;
      page.addEventListener("mouseup", this.release);
      page.addEventListener("dragend", this.release);
    }
    release = () => {
      this.forget();
      this.timer = setTimeout(() => {
        if (!this.pressed) return;
        this.pressed = false;
        this.view.dispatch({ effects: released.of(null) });
      }, SECOND_CLICK);
    };
    forget() {
      clearTimeout(this.timer);
      const page = this.view.dom.ownerDocument;
      page.removeEventListener("mouseup", this.release);
      page.removeEventListener("dragend", this.release);
    }
    destroy() {
      this.forget();
    }
  },
  {
    decorations: (p) => p.all,
    eventHandlers: {
      mousedown() {
        this.press();
      },
    },
  },
);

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
        // A callout has its own look.
        if (kind === quote && CALLOUT.test(doc.lineAt(node.from).text)) return true;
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

/** How wide one character before an item's text is, in em. The styles widen a space to this. */
const COLUMN = 0.5;
/** Deeper than this, only the first line of an item moves in further. */
const MOST_COLUMNS = 24;
/** The quote marks before a list that is inside a quote. */
const QUOTED = /^(?:[ \t]{0,3}>[ \t]?)*/;

const gap = Decoration.mark({ class: "nb-list-gap" });
/** Holds "-" and "•" alike, so an item's text stays where it is when one becomes the other. */
const listMark = (columns: number) =>
  Decoration.mark({
    class: "nb-list-mark",
    attributes: { style: `min-width: ${columns * COLUMN}em` },
    // Around the bullet too, which takes the marker's place.
    inclusive: true,
  });
/** A tab ends where the font says, unless it has a box of its own. */
const tab = (columns: number) =>
  Decoration.mark({
    class: "nb-list-tab",
    attributes: { style: `tab-size: ${columns * COLUMN}em` },
  });
const hanging = (columns: number) =>
  Decoration.line({
    class: "nb-item",
    attributes: { style: `--hang: ${Math.min(columns, MOST_COLUMNS) * COLUMN}em` },
  });

/** How many columns a line's start takes. A tab goes to the next fourth one, as in Markdown. */
function columnsOf(text: string): number {
  let at = 0;
  for (const c of text) at += c === "\t" ? 4 - (at % 4) : 1;
  return at;
}

/** The spaces a line starts with, up to a number of columns. */
function indentOf(text: string, most: number): string {
  let end = 0;
  while (/[ \t]/.test(text.charAt(end)) && columnsOf(text.slice(0, end + 1)) <= most) end += 1;
  return text.slice(0, end);
}

/** Lets every line of a list item start where its text does, not under its marker. */
function lists(view: EditorView): DecorationSet {
  const { doc } = view.state;
  const found = new Map<number, { columns: number; marks: Range<Decoration>[] }>();
  /** Spaces and tabs from a position on, with the columns that are before them. */
  const spaces = (from: number, to: number, done = 0) => {
    const out: Range<Decoration>[] = [];
    let at = done;
    for (let n = from; n < to; n += 1) {
      const wide = doc.sliceString(n, n + 1) === "\t" ? 4 - (at % 4) : 1;
      out.push((wide > 1 ? tab(wide) : gap).range(n, n + 1));
      at += wide;
    }
    return out;
  };
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter: (node) => {
        if (node.name === "FencedCode" || node.name === "CodeBlock") {
          const last = doc.lineAt(Math.min(node.to, to)).number;
          for (let n = doc.lineAt(Math.max(node.from, from)).number; n <= last; n += 1) {
            // A block that starts beside the marker leaves the marker as it is.
            if (doc.line(n).from >= node.from || n > doc.lineAt(node.from).number) {
              found.delete(doc.line(n).from);
            }
          }
          return false;
        }
        const mark = node.name === "ListItem" ? node.node.firstChild : null;
        if (mark?.name !== "ListMark") return true;
        const first = doc.lineAt(mark.from);
        const task = taskOf(view.state, node.node);
        const start = first.from + (QUOTED.exec(first.text)?.[0].length ?? 0);
        const text =
          mark.to + (/^[ \t]{0,4}/.exec(doc.sliceString(mark.to, mark.to + 4))?.[0].length ?? 0);
        // A box takes the place of its marks, and is as wide as three columns.
        const boxed = task?.from === mark.from;
        const columns =
          columnsOf(doc.sliceString(start, boxed ? mark.from : text)) + (boxed ? 3 : 0);
        const before = doc.sliceString(start, mark.from);
        // "- - a" is an item inside an item, on one line.
        const outer = before.trim()
          ? (found.get(first.from)?.marks ?? [])
          : spaces(start, mark.from);
        const itself = listMark(mark.to - mark.from).range(mark.from, mark.to);
        found.set(first.from, {
          columns,
          marks: boxed
            ? outer
            : [
                ...outer,
                itself,
                ...spaces(mark.to, text, columnsOf(doc.sliceString(start, mark.to))),
              ],
        });
        const last = doc.lineAt(Math.min(node.to, to)).number;
        for (let n = Math.max(first.number + 1, doc.lineAt(from).number); n <= last; n += 1) {
          const line = doc.line(n);
          const own = line.from + (QUOTED.exec(line.text)?.[0].length ?? 0);
          const indent = indentOf(doc.sliceString(own, line.to), columns);
          if (!indent || own + indent.length === line.to) continue;
          const marks = spaces(own, own + indent.length);
          found.set(line.from, { columns: columnsOf(indent), marks });
        }
        return true;
      },
    });
  }
  const out = [...found].flatMap(([at, { columns, marks }]) => [
    hanging(columns).range(at),
    ...marks,
  ]);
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

const listLines = ViewPlugin.fromClass(
  class {
    all: DecorationSet;
    constructor(view: EditorView) {
      this.all = lists(view);
    }
    update(u: ViewUpdate) {
      if (stale(u)) this.all = lists(u.view);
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

const tagged = Decoration.mark({
  class: "nb-tag",
  attributes: { title: "Ctrl+click to see every page with this tag" },
});

const tagMarks = ViewPlugin.fromClass(
  class {
    all: DecorationSet;
    constructor(view: EditorView) {
      this.all = this.build(view);
    }
    update(u: ViewUpdate) {
      if (stale(u)) this.all = this.build(u.view);
    }
    build({ state, visibleRanges }: EditorView): DecorationSet {
      return Decoration.set(
        visibleRanges.flatMap(({ from, to }) =>
          tagsIn(state.sliceDoc(from, to)).flatMap(({ at, name }) => {
            const start = from + at;
            return inCode(state, start) ? [] : [tagged.range(start, start + name.length + 1)];
          }),
        ),
        true,
      );
    }
  },
  {
    decorations: (p) => p.all,
    eventHandlers: {
      mousedown(event, view) {
        const tag = event.target instanceof Element && event.target.closest(".nb-tag");
        if (!tag || event.button !== 0 || !(event.ctrlKey || event.metaKey)) return false;
        event.preventDefault();
        hostOf(view)?.openTag((tag.textContent ?? "").slice(1));
        return true;
      },
    },
  },
);

/** Does what the caret touches: opens a marker, page link or tag, ticks a task, folds a toggle. */
export function openAtCaret(view: EditorView): boolean {
  const { state } = view;
  const { head, empty } = state.selection.main;
  if (!empty && tickHere(view)) return true;
  const line = state.doc.lineAt(head);
  // On a task the keys tick it, and only right before a link do they follow that.
  const task = taskText(state, line) !== null;
  const touches = (from: number, to: number) =>
    from === head || (!task && from < head && to >= head);
  const here = references(state, line.from, line.to).find((r) => touches(r.from, r.to));
  if (here) {
    if (!(here.widget instanceof Marker)) hostOf(view)?.openNote(here.id);
    else if (here.widget.number) hostOf(view)?.openSource(here.id, null);
    return true;
  }
  const tag = tagsIn(line.text).find(({ at, name }) =>
    touches(line.from + at, line.from + at + name.length + 1),
  );
  if (!tag || inCode(state, line.from + tag.at)) return tickHere(view) || changeCallout(view);
  hostOf(view)?.openTag(tag.name);
  return true;
}

export const marks: Extension = [
  language,
  listKeys,
  syntaxHighlighting(styles),
  lineStyles,
  hiddenMarks,
  // After the marks, so its box goes around the bullet too.
  listLines,
  inline,
  tagMarks,
  tasks,
  callouts,
  places,
  tables,
];
