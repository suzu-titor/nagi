import type { PageSource } from "../../lib/contracts";
import type { CiteLookup } from "../markdown";
import { writing } from "./writing";

/** `[^id]` in a page's text. */
export const CITE = /\[\^([a-z0-9]{6,12})\]/g;
/**
 * `[Title](nagi:note/ID)` in a page's text, which says what the page is called now. With
 * `"own"` after the id someone chose the words, and they stay.
 */
export const PAGE_LINK = /\[([^\]\n]*)\]\(nagi:note\/([\w.-]{1,80})( "own")?\)/g;

/** What a link to a page says. `title` is what the page is called now, if it is known. */
export const linkWords = (words: string, own: boolean, title: string | undefined): string =>
  (own && words.trim()) || title?.trim() || words.trim() || "Untitled";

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

const SHORT = 28;
/** A title that fits into a line of text. Cut between words where it can be. */
export function shortTitle(title: string): string {
  const all = [...title.trim()];
  if (all.length <= SHORT) return all.join("");
  const cut = all.slice(0, SHORT).join("");
  return `${cut.replace(/\s+\S{0,12}$/, "").replace(/[\s,;:.–-]+$/, "")}…`;
}

/** For the rendered text: the same numbers the editor and the list of sources show. */
export function lookup(numbers: Map<string, number>, sources: readonly PageSource[]): CiteLookup {
  return (id) => {
    const source = sources.find((s) => s.id === id);
    const number = numbers.get(id);
    if (!source || !number) return null;
    const label = sourceTitle(source);
    return {
      number,
      label,
      ...(writing().citations === "titles" ? { text: shortTitle(label) } : {}),
    };
  };
}

/** Only the sources a piece of text cites. */
export const citedIn = (text: string, sources: readonly PageSource[]) => {
  const numbers = numbered(text, sources);
  return sources.filter((s) => numbers.has(s.id));
};

/** The ids a text cites that none of these sources has. */
export function uncovered(text: string, sources: readonly PageSource[]): string[] {
  const have = new Set(sources.map((s) => s.id));
  const loose = (all: string) => [
    ...new Set([...all.matchAll(CITE)].flatMap(([, id]) => (id && !have.has(id) ? [id] : []))),
  ];
  // Nearly always there are none, and then the code does not have to be found.
  return loose(text).length ? loose(withoutCode(text)) : [];
}

/**
 * Fits a text to the page it goes into. The same passage keeps one number however
 * often it is cited, so a source the page already has is used again.
 */
export function fitted(
  text: string,
  offered: readonly PageSource[],
  have: readonly PageSource[],
): { body: string; sources: PageSource[] } {
  const sources: PageSource[] = [];
  const instead = new Map<string, string>();
  for (const source of offered) {
    const all = [...have, ...sources];
    if (all.some((s) => s.id === source.id)) continue;
    const twin = source.excerpt
      ? all.find((s) => s.url === source.url && s.excerpt === source.excerpt)
      : undefined;
    if (twin) instead.set(source.id, twin.id);
    else sources.push({ ...source });
  }
  const body = text.replace(CITE, (marker, id: string) =>
    instead.has(id) ? `[^${instead.get(id)}]` : marker,
  );
  return { body, sources };
}

/** A link to another page, as Markdown. Brackets would end the title early. */
export const pageLink = (title: string, id: string, own = false) =>
  `[${title.replace(/[[\]\\\n]/g, " ").trim() || "Untitled"}](nagi:note/${id}${own ? ' "own"' : ""})`;
