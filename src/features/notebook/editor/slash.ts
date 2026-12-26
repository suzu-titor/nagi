/** `/` at the start of a line offers what can be done and written there. */
import {
  type CompletionContext,
  type CompletionResult,
  type CompletionSection,
  closeCompletion,
  startCompletion,
} from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";
import type { IconName } from "../../../ui";
import { recipient } from "../asks";
import { longDay } from "../linked";
import { asParagraphs } from "../passage";
import type { Action } from "../requests";
import { heading, type Item, put } from "./complete";
import { inPlaceOf } from "./later";
import { inCode } from "./marks";
import { openAskBox } from "./selection-bar";
import { hostOf } from "./state";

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
const TEMPLATES = heading("Templates", 3);

/** `‸` is where the caret goes. Two of them have what is selected between them. */
const CARET = "‸";

/** Puts lines into the page, each behind the quote marks of the line they are written on. */
function write(view: EditorView, from: number, to: number, text: string, alone: boolean): void {
  const { doc } = view.state;
  const line = doc.lineAt(from);
  const lead = doc.sliceString(line.from, from);
  const bare = (n: number) => /^[\s>]*$/.test(doc.line(n).text);
  // On its own lines, or a divider would make a heading of the text above it.
  const before = alone && line.number > 1 && !bare(line.number - 1) ? "\n" : "";
  const after = alone && line.number < doc.lines && !bare(line.number + 1) ? "\n" : "";
  const [start = "", ...rest] = `${before}${text}${after}`
    .replaceAll("\n", `\n${lead}`)
    .split(CARET);
  const insert = start + rest.join("");
  const anchor = from + (rest.length ? start.length : insert.length);
  const head = rest.length > 1 ? anchor + (rest[0]?.length ?? 0) : anchor;
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor, head },
    scrollIntoView: true,
    userEvent: "input.complete",
  });
}

type Entry = Item & {
  /** Other words it is looked for with. */
  also?: string;
  /** Only shown once it is looked for. */
  extra?: boolean;
};

const block = (label: string, sign: string, text: string, also = "", alone = false): Entry => ({
  label,
  sign,
  also,
  section: WRITE,
  apply: (view, _, from, to) => write(view, from, to, text, alone),
});
const callout = (label: string, word: string): Entry => ({
  ...block(label, "!", `> [!${word}] \n> ${CARET}`, "", true),
});

const BLOCKS: Entry[] = [
  block("Heading", "##", "## "),
  block("Small heading", "###", "### "),
  block("List", "-", "- ", "bullets"),
  block("Numbered list", "1.", "1. "),
  block("Checklist", "[ ]", "- [ ] ", "to-do todo task"),
  block("Quote", ">", "> "),
  callout("Callout", "note"),
  ...["Tip", "Question", "Warning"].map((kind) => ({
    ...callout(kind, kind.toLowerCase()),
    detail: "Callout",
    extra: true,
  })),
  { ...block("Toggle", "", `> [!toggle]+ ${CARET}\n> `, "fold", true), icon: "right" },
  block("Table", "|", `| ${CARET}Column${CARET} | Column |\n| --- | --- |\n|  |  |`, "", true),
  { ...block("Code", "", `\`\`\`\n${CARET}\n\`\`\``, "", true), icon: "build" },
  block("Divider", "—", `---\n${CARET}`, "line rule", true),
  {
    label: "Link to a page",
    sign: "[[",
    section: WRITE,
    apply: (view, _, from, to) => {
      put(view, from, to, "[[");
      startCompletion(view);
    },
  },
  {
    label: "Today's date",
    icon: "history",
    also: "day now",
    section: WRITE,
    apply: (view, _, from, to) => put(view, from, to, longDay()),
  },
];

function asks(): Entry[] {
  const ask = (label: string, icon: IconName, action: Action): Entry => ({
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
  return [
    ask("Ask Nagi", "agent", "ask"),
    ask("Summarize this page", "file", "summary"),
    ask("Draft a brief", "review", "brief"),
  ];
}

const templates = (view: EditorView): Entry[] =>
  (hostOf(view)?.templates() ?? []).map(({ id, title }) => ({
    label: title,
    icon: "copy",
    detail: "Template",
    also: "template",
    section: TEMPLATES,
    apply: (v, _, from, to) => {
      closeCompletion(v);
      const text = hostOf(v)?.fromTemplate(id) ?? Promise.resolve(null);
      void inPlaceOf(v, from, to, text, (made, start, end) => {
        const { state } = v;
        const rest = state.sliceDoc(0, start) + state.sliceDoc(end);
        put(v, start, end, asParagraphs(rest, start, made));
      });
    },
  }));

/** The best are the names that start with what was typed, then those with it in another word. */
function rank(entry: Entry, typed: string): number | null {
  if (entry.label.toLowerCase().startsWith(typed)) return entry.extra ? 1 : 0;
  return ` ${entry.label} ${entry.also ?? ""}`.toLowerCase().includes(` ${typed}`) ? 2 : null;
}

export function slash(context: CompletionContext): CompletionResult | null {
  const { view, state, pos } = context;
  const line = state.doc.lineAt(pos);
  const m = /^((?: {0,3}> ?)*)\/([\p{L}\d-][\p{L}\d -]{0,24})?$/u.exec(
    state.sliceDoc(line.from, pos),
  );
  if (!m || !view) return null;
  const from = line.from + (m[1] as string).length;
  if (inCode(state, from)) return null;
  const typed = (m[2] ?? "").trimEnd().toLowerCase();
  const all = [...asks(), ...BLOCKS, ...templates(view)];
  if (!typed) return { from, options: all.filter((e) => !e.extra), filter: false };
  // The best comes first now, and Enter takes it, so the groups are left out.
  const options = all
    .flatMap((entry) => {
      const at = rank(entry, typed);
      return at === null ? [] : [{ entry, at }];
    })
    .sort((a, b) => a.at - b.at)
    .map(({ entry: { section: _, ...entry } }) => entry);
  return options.length ? { from, options, filter: false } : null;
}
