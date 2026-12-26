/** Shows a table as a table. Its Markdown comes back while the caret is in it. */
import { syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  type Extension,
  StateEffect,
  StateField,
  type Transaction,
} from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from "@codemirror/view";
import { isSafeOpenUrl, renderMarkdown } from "../../markdown";
import { CITE, lookup, PAGE_LINK } from "../cite";
import type { Span } from "../passage";
import { hostOf, pageData, setPageData, withSources } from "./state";

/** The mouse button is up again, and no second click followed. */
export const released = StateEffect.define<null>();
const focused = StateEffect.define<boolean>();

/** Where the text of a cell ends in its line. A cell the line does not have is its last one. */
export function cellEnd(line: string, cell: number): number {
  const start = line.length - line.trimStart().length;
  let at = line.charAt(start) === "|" ? start + 1 : start;
  let end = line.length;
  for (let n = 0, i = at; i <= line.length; i += 1) {
    if (line.charAt(i) === "\\") i += 1;
    else if (line.charAt(i) === "|" || i === line.length) {
      if (i === line.length && !line.slice(at).trim()) break;
      const text = line.slice(at, i);
      end = at + (text.trim() ? text.trimEnd().length : Math.min(1, text.length));
      if (n === cell) break;
      n += 1;
      at = i + 1;
    }
  }
  return end;
}

class Table extends WidgetType {
  constructor(
    readonly text: string,
    /** What its source markers and page links show. */
    readonly named: string,
  ) {
    super();
  }
  override eq(o: Table): boolean {
    return o.text === this.text && o.named === this.named;
  }
  override get estimatedHeight(): number {
    return (this.text.split("\n").length - 1) * 40;
  }
  override toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("div");
    el.className = "md nb-table";
    const { numbers, sources, titles } = view.state.field(pageData);
    el.innerHTML = renderMarkdown(this.text, lookup(numbers, sources), {
      tags: true,
      titleOf: (id) => titles.get(id),
    });
    // Like the markers in the text: reached with Ctrl+Enter, and from the list of sources.
    for (const link of el.querySelectorAll<HTMLElement>("a, .md-tag")) link.tabIndex = -1;
    el.onmousedown = (e) => e.preventDefault();
    el.onclick = (e) => {
      e.preventDefault();
      if (!(e.target instanceof Element)) return;
      const link = e.target.closest("a");
      const tag = e.target.closest(".md-tag");
      const href = link?.getAttribute("href") ?? "";
      const inside = /^nagi:(cite|note)\/(.+)$/.exec(href);
      if (inside?.[1] === "cite") hostOf(view)?.openSource(inside[2] as string, link);
      else if (inside) hostOf(view)?.openNote(inside[2] as string);
      else if (isSafeOpenUrl(href)) hostOf(view)?.openUrl(href);
      else if (tag) hostOf(view)?.openTag((tag.textContent ?? "").slice(1));
      else edit(view, el, e.target);
    };
    return el;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

/** Puts the caret into the cell that was clicked. */
function edit(view: EditorView, table: HTMLElement, target: Element) {
  const { doc } = view.state;
  const cell = target.closest<HTMLTableCellElement>("th, td");
  const row = cell ? [...table.querySelectorAll("tr")].indexOf(cell.parentElement as never) : 0;
  // The second line only says that this is a table.
  const first = doc.lineAt(view.posAtDOM(table)).number;
  const line = doc.line(Math.min(first + (row > 0 ? row + 1 : 0), doc.lines));
  view.focus();
  view.dispatch({
    selection: { anchor: line.from + cellEnd(line.text, cell?.cellIndex ?? 0) },
    effects: focused.of(true),
  });
}

/** Every table that has its lines to itself. One in a quote or a list stays as it is written. */
function find(state: EditorState): Span[] {
  const out: Span[] = [];
  for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
    if (node.name !== "Table") continue;
    out.push({ from: state.doc.lineAt(node.from).from, to: state.doc.lineAt(node.to).to });
  }
  return out;
}

interface Tables {
  all: readonly Span[];
  /** Where the tables start that show their Markdown. */
  open: readonly number[];
  focus: boolean;
  shown: DecorationSet;
}

/** Whether a selection needs the Markdown. One that only goes across a table does not. */
function wanted({ selection }: EditorState, table: Span, focus: boolean, was: boolean): boolean {
  return selection.ranges.some((range) => {
    if (range.from > table.to || range.to < table.from) return false;
    // Without the keyboard a selection still counts: something may be asked about it.
    if (range.empty) return focus;
    const within = (at: number) => at > table.from && at < table.to;
    return was || within(range.anchor) || within(range.head);
  });
}

function draw(state: EditorState, all: readonly Span[], open: readonly number[]): DecorationSet {
  const { numbers, sources, titles } = state.field(pageData);
  const cite = lookup(numbers, sources);
  return Decoration.set(
    all.flatMap(({ from, to }) => {
      if (open.includes(from)) return [];
      const text = state.sliceDoc(from, to);
      const named = [
        ...[...text.matchAll(CITE)].map(([, id]) => cite(id as string)),
        ...[...text.matchAll(PAGE_LINK)].map((m) => titles.get(m[2] as string)),
      ];
      const widget = new Table(text, JSON.stringify(named));
      return [Decoration.replace({ widget, block: true }).range(from, to)];
    }),
  );
}

function update(was: Tables, tr: Transaction): Tables {
  let { focus } = was;
  let asked = false;
  for (const e of tr.effects) {
    if (e.is(focused)) focus = e.value;
    if (e.is(focused) || e.is(released)) asked = true;
  }
  const read = tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state);
  const data = tr.effects.some((e) => e.is(setPageData));
  if (!read && !data && !asked && !tr.selection) return was;
  const all = read ? find(tr.state) : was.all;
  let open = tr.docChanged ? was.open.map((at) => tr.changes.mapPos(at, -1)) : was.open;
  // Nothing moves under a mouse button that is down. What Nagi puts in arrives as it will look.
  const still = !asked && (tr.isUserEvent("select.pointer") || !!tr.annotation(withSources));
  if (!still) {
    open = all
      .filter((table) => wanted(tr.state, table, focus, open.includes(table.from)))
      .map((table) => table.from);
  }
  const same = open.length === was.open.length && open.every((at, n) => at === was.open[n]);
  if (!read && !data && same) return { ...was, focus };
  return { all, open, focus, shown: draw(tr.state, all, open) };
}

const field = StateField.define<Tables>({
  create(state) {
    const all = find(state);
    return { all, open: [], focus: false, shown: draw(state, all, []) };
  },
  update,
  // Block widgets have to come from the state, not from a view plugin.
  provide: (f) => EditorView.decorations.from(f, (tables) => tables.shown),
});

/** An arrow key steps over a block. Into a table it has to go, or only the mouse could change it. */
const enter = (forward: boolean) => (view: EditorView) => {
  const { main } = view.state.selection;
  if (!main.empty) return false;
  const next = view.moveVertically(main, forward).head;
  const { all, open } = view.state.field(field);
  const passed = all.filter(
    ({ from, to }) =>
      !open.includes(from) &&
      (forward ? main.head < from && from <= next : next <= to && to < main.head),
  );
  const table = forward ? passed[0] : passed.at(-1);
  if (!table) return false;
  const anchor = forward ? table.from : view.state.doc.lineAt(table.to).from;
  view.dispatch({ selection: { anchor }, scrollIntoView: true, userEvent: "select" });
  return true;
};

export const tables: Extension = [
  pageData,
  field,
  keymap.of([
    { key: "ArrowDown", run: enter(true) },
    { key: "ArrowUp", run: enter(false) },
  ]),
  EditorView.focusChangeEffect.of((_, focusing) => focused.of(focusing)),
];
