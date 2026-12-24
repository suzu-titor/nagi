/** `@` names a source or a page. `/` at the start of a line offers what can be done there. */
import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSection,
  closeCompletion,
} from "@codemirror/autocomplete";
import { insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { render } from "solid-js/web";
import { Icon, type IconName } from "../../../ui";
import { recipient } from "../asks";
import { pageLink, sourceTitle } from "../cite";
import { nameOf } from "../pages";
import type { Action } from "../requests";
import { openAskBox } from "./selection-bar";
import { hostOf, pageData } from "./state";

type Item = Completion & {
  icon?: IconName;
  number?: number;
  /** The Markdown a choice types, shown in place of an icon. */
  sign?: string;
};

const heading = (name: string, rank: number): CompletionSection => ({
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
const ASK: CompletionSection = {
  name: "ask",
  rank: 1,
  header: () => {
    const el = document.createElement("li");
    el.hidden = true;
    return el;
  },
};
const WRITE: CompletionSection = {
  name: "write",
  rank: 2,
  header: () => {
    const el = document.createElement("li");
    el.className = "nb-menu-rule";
    el.role = "separator";
    return el;
  },
};

function put(view: EditorView, from: number, to: number, insert: string): void {
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    userEvent: "input.complete",
  });
}

/** Keeps the typed text. Enter does what it does anywhere else. */
const nothing = (query: string): Item => ({
  label: `Nothing called “${query}”`,
  type: "none",
  apply: (view) => {
    closeCompletion(view);
    insertNewlineContinueMarkup(view);
  },
});

function mentions(context: CompletionContext): CompletionResult | null {
  const typed = context.matchBefore(/(?:^|[\s(])@[^\s@][^@\n]{0,40}$|(?:^|[\s(])@$/);
  const view = context.view;
  if (!typed || !view) return null;
  const from = typed.from + typed.text.indexOf("@");
  const query = typed.text.slice(typed.text.indexOf("@") + 1);
  const wanted = query.trim().toLowerCase();
  const fits = (text: string) => text.toLowerCase().includes(wanted);
  const { sources, numbers } = context.state.field(pageData);
  const options: Item[] = [
    ...sources
      .filter((s) => fits(sourceTitle(s)) || fits(s.excerpt ?? ""))
      .map((s) => ({
        label: sourceTitle(s),
        detail: s.excerpt ?? undefined,
        section: SOURCES,
        number: numbers.get(s.id) ?? 0,
        apply: (v: EditorView, _: Completion, a: number, b: number) => {
          // The marker belongs right after the claim.
          const space = v.state.sliceDoc(a - 1, a) === " " ? 1 : 0;
          put(v, a - space, b, `[^${s.id}]`);
        },
      }))
      .sort((a, b) => (a.number || 1e6) - (b.number || 1e6)),
    ...(hostOf(view)?.others() ?? [])
      .filter((n) => fits(nameOf(n)))
      .map((n) => ({
        label: nameOf(n),
        section: PAGES,
        icon: "file" as const,
        apply: (v: EditorView, _: Completion, a: number, b: number) =>
          put(v, a, b, `${pageLink(nameOf(n), n.id)} `),
      })),
  ];
  // Past the first word this is ordinary writing with an @ in it.
  if (options.length === 0 && (/\s/.test(query) || !query)) return null;
  return { from, options: options.length ? options : [nothing(query)], filter: false };
}

function actions(context: CompletionContext): CompletionResult | null {
  const typed = context.matchBefore(/^\/[\p{L} ]{0,24}$/u);
  if (!typed || context.state.doc.lineAt(context.pos).from !== typed.from) return null;
  const query = typed.text.slice(1).toLowerCase();
  const ask = (label: string, icon: IconName, action: Action): Item => ({
    label,
    icon,
    // Asking opens a field first, and that says it. The others send the page at once.
    detail: action === "ask" ? undefined : (recipient() ?? undefined),
    section: ASK,
    apply: (view, _, from, to) => {
      put(view, from, to, "");
      const span = { from, to: from };
      if (action === "ask") openAskBox(view, span);
      else hostOf(view)?.ask(view, action, span);
    },
  });
  const write = (label: string, sign: string): Item => ({
    label,
    sign,
    section: WRITE,
    apply: (view, _, from, to) => put(view, from, to, `${sign} `),
  });
  const options = [
    ask("Ask Nagi", "agent", "ask"),
    ask("Summarize this page", "file", "summary"),
    ask("Draft a brief", "review", "brief"),
    write("Heading", "##"),
    write("List", "-"),
    write("Quote", ">"),
  ].filter((o) => o.label.toLowerCase().includes(query));
  if (options.length === 0) return null;
  return { from: typed.from, options, filter: false };
}

function lead(item: Completion): Node | null {
  const { icon, number, sign } = item as Item;
  const el = document.createElement("span");
  el.className = "nb-menu-lead";
  if (number !== undefined) {
    el.dataset.number = "";
    el.textContent = number ? String(number) : "";
  } else if (sign) {
    el.dataset.sign = "";
    el.textContent = sign;
  } else if (icon) {
    render(() => <Icon name={icon} />, el);
  } else return null;
  return el;
}

export const menus: Extension = autocompletion({
  override: [mentions, actions],
  icons: false,
  // Arrow keys, Enter and Esc come with it. The first choice is ready at once.
  interactionDelay: 0,
  activateOnTypingDelay: 0,
  tooltipClass: () => "ui-menu nb-menu",
  optionClass: (item) => (item.type === "none" ? "nb-menu-none" : ""),
  addToOptions: [{ render: lead, position: 10 }],
});
