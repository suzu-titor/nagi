import DOMPurify from "dompurify";
import MarkdownIt from "markdown-it";
import { blocks, type Env, type Look } from "./blocks";

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: false,
  xhtmlOut: false,
});

const SAFE_HREF = /^(https?:|mailto:)/i;
/** Links Nagi handles itself. They never reach the browser. */
const INTERNAL = /^nagi:(note|cite)\/[\w.-]{1,80}$/;

md.validateLink = (url) => SAFE_HREF.test(url) || INTERNAL.test(url);

export interface CiteMark {
  /** Shown to the reader. */
  number: number;
  /** Read out and shown on hover. */
  label: string;
  /** Shown instead of the number. */
  text?: string;
}
/** Looks up an id such as "S1.p4" or a note's own source id. Null when it does not exist. */
export type CiteLookup = (id: string) => CiteMark | null;

const REPLY_CITE = /^\[(S\d+\.p\d+(?:\s*[,;]\s*S\d+\.p\d+)*)\]/;
const NOTE_CITE = /^\[\^([a-z0-9]{6,12})\]/;

// Runs before links, and never inside code, which has its own rules.
md.inline.ruler.before("link", "cite", (state, silent) => {
  const cite = (state.env as { cite?: CiteLookup } | undefined)?.cite;
  if (!cite || state.src.charCodeAt(state.pos) !== 0x5b) return false;
  const rest = state.src.slice(state.pos, state.pos + 2_000);
  const match = REPLY_CITE.exec(rest) ?? NOTE_CITE.exec(rest);
  if (!match) return false;
  if (!silent) {
    // A marker belongs to the word before it and never starts a line.
    state.pending = state.pending.replace(/ +$/, "");
    for (const id of (match[1] as string).split(/\s*[,;]\s*/)) {
      const mark = cite(id);
      const { escapeHtml } = md.utils;
      state.push("html_inline", "", 0).content = mark
        ? `\u2060<a class="md-cite${mark.text ? " md-cite-named" : ""}" href="nagi:cite/${id}" title="${escapeHtml(mark.label)}" aria-label="Source ${mark.number}: ${escapeHtml(mark.label)}">${escapeHtml(mark.text ?? String(mark.number))}</a>`
        : `<span class="md-cite-missing" title="The reply names a source that was not sent">source missing</span>`;
    }
  }
  state.pos += match[0].length;
  return true;
});

md.renderer.rules.image = (tokens, idx) => {
  const token = tokens[idx];
  const rawAlt = token?.content || token?.attrGet("alt") || "Image";
  const alt = String(rawAlt).trim() || "Image";
  return `<span class="md-image">${md.utils.escapeHtml(alt)}</span>`;
};

// A box around it, so a wide table scrolls and stays a table for a screen reader.
md.renderer.rules.table_open = () => '<div class="md-table"><table>\n';
md.renderer.rules.table_close = () => "</table></div>\n";

md.use(blocks);

let hooked = false;

function ensureHook(): void {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (!(node instanceof Element) || node.tagName !== "A") return;
    const href = node.getAttribute("href") ?? "";
    if (!SAFE_HREF.test(href) && !INTERNAL.test(href)) {
      node.removeAttribute("href");
      node.removeAttribute("target");
      return;
    }
    node.setAttribute("rel", "noopener noreferrer");
  });
}

/**
 * Where the character inside the brackets of every task is, in the order the boxes are drawn.
 * It is asked for when one is ticked, so a page is not read twice for nothing.
 */
export function taskPlaces(source: string): number[] {
  const env: Env = {};
  md.parse(source, env);
  const starts = [0, ...[...source.matchAll(/\r\n?|\n/g)].map((m) => m.index + m[0].length)];
  return (env.boxes ?? []).map(({ line, column }) => (starts[line] ?? 0) + column);
}

/** Renders Markdown to HTML that is safe to put in the trusted UI. */
export function renderMarkdown(source: string, cite?: CiteLookup, look: Look = {}): string {
  ensureHook();
  const raw = md.render(source, { ...look, cite });
  return DOMPurify.sanitize(raw, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      "img",
      "svg",
      "math",
      "iframe",
      "object",
      "embed",
      "form",
      "input",
      "textarea",
      "button",
      "video",
      "audio",
      "source",
      "link",
      "meta",
      "base",
    ],
    FORBID_ATTR: ["style", "srcset"],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|nagi:(?:note|cite)\/)/i,
  });
}

export function isSafeOpenUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}
