/** `[[` names a page, `@` a source or a page, and `#` a tag that exists. */
import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSection,
  closeCompletion,
} from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";
import type { IconName } from "../../../ui";
import { pageLink, sourceTitle } from "../cite";
import { inPlaceOf } from "./later";
import { inCode } from "./marks";
import { hostOf, pageData } from "./state";

export type Item = Completion & {
  icon?: IconName;
  number?: number;
  /** The Markdown a choice types, shown in place of an icon. */
  sign?: string;
};

export const heading = (name: string, rank: number): CompletionSection => ({
  name,
  rank,
  header: (section) => {
    const el = document.createElement("li");
    el.className = "ui-menu-heading";
    el.role = "presentation";
    el.textContent = section.name;
    return el;
  },
});
const SOURCES = heading("Sources on this page", 1);
const PAGES = heading("Pages", 2);
/** More than this no one reads. Another letter finds the rest. */
const MOST = 50;

export function put(view: EditorView, from: number, to: number, insert: string): void {
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    scrollIntoView: true,
    userEvent: "input.complete",
  });
}

const plain = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** How well a title fits what was typed. 0 is the title itself, and null does not fit. */
export function rankOf(title: string, typed: string): number | null {
  const [text, wanted] = [plain(title), plain(typed)];
  if (text === wanted) return 0;
  const at = text.indexOf(wanted);
  if (at === 0) return 1;
  if (at > 0) return text.includes(` ${wanted}`) ? 2 : 3;
  return wanted.split(" ").every((word) => text.includes(word)) ? 4 : null;
}

/** The best first. What fits as well stays in the order it came in. */
export function best<T>(all: readonly T[], typed: string, text: (item: T) => string): T[] {
  return all
    .flatMap((item) => {
      const rank = rankOf(text(item), typed);
      return rank === null ? [] : [{ item, rank }];
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ item }) => item);
}

/** The pages that fit. */
function pageItems(view: EditorView, typed: string): Item[] {
  const pages = best(hostOf(view)?.others() ?? [], typed, (p) => p.title);
  return pages.slice(0, MOST).map((p) => ({
    label: p.title,
    detail: p.from,
    section: PAGES,
    icon: "file",
    apply: (v, _, from, to) => put(v, from, to, pageLink(p.title, p.id)),
  }));
}

/** Makes the page and leaves a link to it, while the person writes on. */
const newPage = (title: string): Item => ({
  label: `New page “${title}”`,
  section: PAGES,
  icon: "plus",
  apply: (view, _, from, to) => {
    closeCompletion(view);
    const made = hostOf(view)?.makePage(title) ?? Promise.resolve(null);
    void inPlaceOf(view, from, to, made, (note, start, end) => {
      const insert = pageLink(note.title, note.id);
      const { main } = view.state.selection;
      const after = main.empty && main.head === end;
      view.dispatch({
        changes: { from: start, to: end, insert },
        selection: after ? { anchor: start + insert.length } : undefined,
        userEvent: "input.complete",
      });
    });
  },
});

function links(view: EditorView, context: CompletionContext): CompletionResult | null {
  const typed = context.matchBefore(/\[\[[^[\]\n]{0,80}$/);
  if (!typed || inCode(context.state, typed.from)) return null;
  const title = typed.text.slice(2).trim();
  const options = pageItems(view, title);
  // A page that is called just that is meant, not a second one.
  const there = hostOf(view)
    ?.others()
    .some((p) => rankOf(p.title, title) === 0);
  if (title && !there) options.push(newPage(title));
  return options.length ? { from: typed.from, options, filter: false } : null;
}

/** `[[Title]]` typed to its end, as in Obsidian, becomes the link it stands for. */
export function closeLink(view: EditorView, from: number, to: number, text: string): boolean {
  if (text !== "]" || from !== to) return false;
  const line = view.state.doc.lineAt(from);
  const typed = /\[\[([^[\]\n]{1,80})\]$/.exec(view.state.sliceDoc(line.from, from));
  if (!typed || inCode(view.state, from - typed[0].length)) return false;
  const page = hostOf(view)
    ?.others()
    .find((p) => rankOf(p.title, typed[1] as string) === 0);
  if (!page) return false;
  put(view, from - typed[0].length, to, pageLink(page.title, page.id));
  return true;
}

/** Stands first where Enter should go on writing. Enter itself is in `menus`. */
const asTyped = (label: string, detail?: string): Item => ({
  label,
  detail,
  type: "typed",
  apply: (view) => {
    closeCompletion(view);
    view.focus();
  },
});

function mentions(view: EditorView, context: CompletionContext): CompletionResult | null {
  const typed = context.matchBefore(/(?:^|[\s(])@[^\s@][^@\n]{0,40}$|(?:^|[\s(])@$/);
  if (!typed) return null;
  const from = typed.from + typed.text.indexOf("@");
  if (inCode(context.state, from)) return null;
  const query = typed.text.slice(typed.text.indexOf("@") + 1);
  const { sources, numbers } = context.state.field(pageData);
  const named: Item[] = best(
    [...sources].sort((a, b) => (numbers.get(a.id) ?? 1e6) - (numbers.get(b.id) ?? 1e6)),
    query,
    (s) => `${sourceTitle(s)} ${s.excerpt ?? ""}`,
  ).map((s) => ({
    label: sourceTitle(s),
    detail: s.excerpt ?? undefined,
    section: SOURCES,
    number: numbers.get(s.id) ?? 0,
    apply: (v, _, a, b) => {
      // The marker belongs right after the claim.
      const space = v.state.sliceDoc(a - 1, a) === " " ? 1 : 0;
      put(v, a - space, b, `[^${s.id}]`);
    },
  }));
  const found = [...named, ...pageItems(view, query)];
  // Past the first word this is ordinary writing with an @ in it.
  const words = /\s/.test(query);
  if (!found.length && (words || !query)) return null;
  const options = found.length ? found : [asTyped(`Nothing called “${query}”`)];
  if (query && !words) options.push(newPage(query));
  return { from, options, filter: false };
}

function tags(view: EditorView, context: CompletionContext): CompletionResult | null {
  const typed = context.matchBefore(/(?:^|[\s(])#[\p{L}\p{N}_/-]{0,60}$/u);
  if (!typed) return null;
  const from = typed.from + typed.text.indexOf("#");
  const name = context.state.sliceDoc(from + 1, context.pos);
  // At the start of a line it is more often a heading.
  if (!name && context.state.doc.lineAt(from).from === from) return null;
  if ((name && !/\D/.test(name)) || inCode(context.state, from)) return null;
  const all = hostOf(view)?.tags() ?? [];
  const same = (tag: string) => tag.toLowerCase() === name.toLowerCase();
  const others = best(
    all.filter((tag) => !same(tag)),
    name,
    (tag) => tag.replaceAll("/", " "),
  );
  if (!others.length) return null;
  const options: Item[] = others.slice(0, MOST).map((tag) => ({
    label: `#${tag}`,
    apply: (v, _, a, b) => put(v, a, b, `#${tag}`),
  }));
  // What was typed is a tag already, and Enter must not make another one of it.
  if (name) options.unshift(asTyped(`#${name}`, all.some(same) ? undefined : "New tag"));
  return { from, options, filter: false };
}

export function names(context: CompletionContext): CompletionResult | null {
  const { view } = context;
  if (!view) return null;
  return links(view, context) ?? mentions(view, context) ?? tags(view, context);
}
