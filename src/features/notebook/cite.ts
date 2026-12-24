import type { PageSource } from "../../lib/contracts";
import type { CiteLookup } from "../markdown";

/** `[^id]` in a page's text. */
export const CITE = /\[\^([a-z0-9]{6,12})\]/g;
/** `[Title](nagi:note/ID)` in a page's text. */
export const PAGE_LINK = /\[([^\]\n]*)\]\(nagi:note\/([\w.-]{1,80})\)/g;

/** Blanks out code, where brackets mean nothing to Nagi. Positions stay the same. */
const withoutCode = (text: string) =>
  text.replace(
    /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[`~]*[ \t]*$|$(?![\s\S]))|(`+)(?!`)[^\n]*?[^`\n]\2(?!`)/gm,
    (code) => code.replace(/[^\n]/g, " "),
  );

/** Counts from 1 in the order the text first uses each source. */
export function numbered(text: string, sources: readonly PageSource[]): Map<string, number> {
  const known = new Set(sources.map((s) => s.id));
  const numbers = new Map<string, number>();
  for (const [, id] of withoutCode(text).matchAll(CITE)) {
    if (id && known.has(id) && !numbers.has(id)) numbers.set(id, numbers.size + 1);
  }
  return numbers;
}

export const sourceTitle = (source: Pick<PageSource, "title" | "url">) =>
  source.title.trim() || source.url;

/** For the rendered text: the same numbers the editor and the list of sources show. */
export function lookup(numbers: Map<string, number>, sources: readonly PageSource[]): CiteLookup {
  return (id) => {
    const source = sources.find((s) => s.id === id);
    const number = numbers.get(id);
    return source && number ? { number, label: sourceTitle(source) } : null;
  };
}

/** Only the sources a piece of text cites. */
export const citedIn = (text: string, sources: readonly PageSource[]) => {
  const numbers = numbered(text, sources);
  return sources.filter((s) => numbers.has(s.id));
};

/** A link to another page, as Markdown. Brackets would end the title early. */
export const pageLink = (title: string, id: string) =>
  `[${title.replace(/[[\]\\\n]/g, " ").trim() || "Untitled"}](nagi:note/${id})`;
