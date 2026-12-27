/** Tasks, callouts, toggles, tags and page titles in rendered Markdown, as the editor draws them. */
import type { MarkdownIt, StateCore, Token } from "markdown-it";
import { CALLOUT_HEAD, calloutName, kindOf } from "../notebook/callouts";
import { tagsIn } from "../notebook/tags";
import { languageName } from "./code-blocks";
import { fileIn } from "./files";

export interface Look {
  /** What a page is called now. A link to it says so, unless its words were chosen. */
  titleOf?: (id: string) => string | undefined;
  /** Tags can be chosen. */
  tags?: boolean;
  /** Tasks can be ticked. Otherwise their boxes are only a picture. */
  ticks?: boolean;
  /** Blocks of code say their language, and can be copied. */
  code?: boolean;
  /** File names can be chosen. */
  files?: boolean;
}
/** What one rendering knows. */
export type Env = Look & {
  /** Where each box is: its line, and the character inside its brackets. */
  boxes?: { line: number; column: number }[];
  [other: string | symbol]: unknown;
};

/** What a line with a box starts with, up to the character inside the brackets. */
const BOXED = /^(?:[ \t]|>|(?:[-*+]|\d+[.)])[ \t])*\[(?=[ xX]\][ \t])/;

const html = (state: StateCore, content: string): Token => {
  const token = new state.Token("html_block", "", 0);
  token.content = content;
  return token;
};

/** Reads what a task says, without the signs around it. */
const spoken = (text: string) =>
  text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\^[^\]]*\]|[*`~]/g, "")
    .trim()
    .slice(0, 200);

function tasks(state: StateCore): void {
  const { escapeHtml } = state.md.utils;
  const env = state.env as Env;
  const lines = state.src.split("\n");
  const out: Token[] = [];
  env.boxes = [];
  for (const [n, token] of state.tokens.entries()) {
    const item = state.tokens[n - 2];
    const line = token.map?.[0] ?? -1;
    const first = token.type === "inline" && item?.type === "list_item_open";
    const lead = first ? BOXED.exec(lines[line] ?? "")?.[0] : undefined;
    if (item && lead && /^\[[ xX]\]/.test(token.content)) {
      const done = token.content.charAt(1) !== " ";
      token.content = token.content.slice(3).trimStart();
      item.attrJoin("class", done ? "md-task md-done" : "md-task");
      env.boxes.push({ line, column: lead.length });
      const label = done ? "Done" : "To do";
      out.push(
        html(
          state,
          env.ticks
            ? `<span class="md-box" role="checkbox" aria-checked="${done}" aria-label="${escapeHtml(spoken(token.content)) || label}"></span>`
            : `<span class="md-box" role="img" aria-label="${label}"></span>`,
        ),
      );
    }
    out.push(token);
  }
  state.tokens = out;
}

/** Turns `> [!tip] Title` and what follows into a callout, or into something that folds. */
function callouts(state: StateCore): void {
  const { tokens } = state;
  for (let n = 0; n < tokens.length; n += 1) {
    const [open, paragraph, text] = tokens.slice(n, n + 3);
    if (open?.type !== "blockquote_open" || paragraph?.type !== "paragraph_open" || !text) continue;
    const [first = "", ...rest] = text.content.split("\n");
    const m = CALLOUT_HEAD.exec(first);
    const end = tokens.findIndex(
      (t, at) => at > n && t.type === "blockquote_close" && t.level === open.level,
    );
    const close = tokens[end];
    if (!m || !close) continue;
    const [, word = "", sign, title = ""] = m;
    const kind = kindOf(word);
    const folds = !!sign || kind === "toggle";
    const mark = kind === "toggle" ? "" : '<i class="md-callout-mark"></i>';
    const named = Object.assign(new state.Token("inline", "", 0), {
      // The word has only letters, digits, _ and -, and is escaped like any other text.
      content: title.trim() || calloutName(word),
      children: [],
    });
    const box = `class="md-callout md-kind-${kind}"`;
    tokens[n] = html(
      state,
      folds
        ? `<details ${box}${sign === "-" ? "" : " open"}><summary>${mark}<span>`
        : `<div ${box}><p class="md-callout-title">${mark}<span>`,
    );
    tokens[end] = html(state, folds ? "</details>\n" : "</div>\n");
    const head = [named, html(state, folds ? "</span></summary>\n" : "</span></p>\n")];
    if (rest.length) {
      text.content = rest.join("\n");
      tokens.splice(n + 1, 0, ...head);
    } else tokens.splice(n + 1, 3, ...head);
  }
}

/** A link to a page says what the page is called now, or the words that someone chose. */
function titles(state: StateCore): void {
  const { titleOf } = state.env as Env;
  for (const { children } of state.tokens) {
    if (!children) continue;
    for (let n = 0; n < children.length; n += 1) {
      const link = children[n];
      const id = /^nagi:note\/(.+)$/.exec(String(link?.attrGet("href") ?? ""))?.[1];
      const end = children.findIndex((t, at) => at > n && t.type === "link_close");
      if (!link || !id || end < 0) continue;
      const written = end > n + 1;
      const own = link.attrGet("title") === "own" && written;
      link.attrs = [["href", `nagi:note/${id}`]];
      const title = own ? undefined : titleOf?.(id);
      if (!title && written) continue;
      const words = new state.Token("text", "", 0);
      words.content = title || "Untitled";
      children.splice(n + 1, end - n - 1, words);
    }
  }
}

/** Named languages, and file names that lead to the file, as a build's replies have them. */
function builds(md: MarkdownIt): void {
  const { escapeHtml } = md.utils;
  const { fence, code_inline: inline } = md.renderer.rules;
  const named = (path: string, words: string) =>
    `<span class="md-file" role="link" title="${escapeHtml(path)}">${words}</span>`;
  md.renderer.rules.fence = (tokens, at, options, env: Env | undefined, self) => {
    const drawn = fence?.(tokens, at, options, env, self) ?? "";
    if (!env?.code) return drawn;
    const word = tokens[at]?.info.trim().split(/\s+/)[0] ?? "";
    const name = escapeHtml(languageName(word) || "Text");
    return `<div class="md-code"><span class="md-code-name">${name}</span>${drawn}</div>\n`;
  };
  md.renderer.rules.code_inline = (tokens, at, options, env: Env | undefined, self) => {
    const drawn = inline?.(tokens, at, options, env, self) ?? "";
    const text = tokens[at]?.content ?? "";
    return env?.files && fileIn(text) ? named(text, drawn) : drawn;
  };
  // A link to a file on this computer is no address, so it would stay as it was typed.
  md.inline.ruler.before("link", "file", (state, silent) => {
    if (!(state.env as Env)?.files || state.src.charCodeAt(state.pos) !== 0x5b) return false;
    const rest = state.src.slice(state.pos, state.pos + 1_000);
    const [whole, words, to] = /^\[([^\]\n]+)\]\(<?([^)>\n]+)>?\)/.exec(rest) ?? [];
    // Written as an address, a drive has a slash before it and spaces are "%20".
    const path = to?.replace(/^(?:file:\/\/)?\/(?=[A-Za-z]:)/, "").replaceAll("%20", " ");
    if (!whole || !words || !path || !fileIn(path)) return false;
    if (!silent) {
      const shown = escapeHtml(words.replace(/^`|`$/g, ""));
      state.push("html_inline", "", 0).content = named(path, `<code>${shown}</code>`);
    }
    state.pos += whole.length;
    return true;
  });
}

export function blocks(md: MarkdownIt): void {
  builds(md);
  // Before the text is read, so what is left of it is read as usual.
  md.core.ruler.after("block", "nagi_tasks", tasks);
  md.core.ruler.after("nagi_tasks", "nagi_callouts", callouts);
  md.core.ruler.push("nagi_titles", titles);

  md.inline.ruler.before("link", "tag", (state, silent) => {
    const { tags } = (state.env ?? {}) as Env;
    if (!tags || state.linkLevel > 0 || state.src.charCodeAt(state.pos) !== 0x23) return false;
    const before = state.src.charAt(state.pos - 1);
    if (before && !/[\s(]/.test(before)) return false;
    const [found] = tagsIn(state.src.slice(state.pos, state.pos + 200));
    if (found?.at !== 0) return false;
    if (!silent) {
      const text = `#${md.utils.escapeHtml(found.name)}`;
      state.push("html_inline", "", 0).content = `<span class="md-tag" role="link">${text}</span>`;
    }
    state.pos += found.name.length + 1;
    return true;
  });
}
