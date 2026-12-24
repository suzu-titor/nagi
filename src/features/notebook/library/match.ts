/** Finding the words of a search in a page, to show the line they are on. */

export interface Line {
  before: string;
  /** Empty when the words are not on this line. */
  match: string;
  after: string;
}

/**
 * Where `query` is in `text`, ignoring case the way the native search does.
 * Some letters grow when lowercased (the Turkish İ), so each place is traced back.
 */
export function find(text: string, query: string): [number, number] | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  let folded = "";
  const from: number[] = [];
  const to: number[] = [];
  let at = 0;
  for (const letter of text) {
    const lower = letter.toLowerCase();
    for (let i = 0; i < lower.length; i++) {
      from.push(at);
      to.push(at + letter.length);
    }
    folded += lower;
    at += letter.length;
  }
  const found = folded.indexOf(needle);
  if (found < 0) return null;
  return [from[found] as number, to[found + needle.length - 1] as number];
}

/** A line of Markdown as a person reads it. */
export function plain(line: string): string {
  return line
    .replace(/^\s*(```.*|~~~.*|[-*_]{3,}\s*)$/, "")
    .replace(/^\s*(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d{1,3}[.)]\s+)/, "")
    .replace(/\[\^[a-z0-9]+\]/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .trim();
}

export function split(text: string, query: string): Line {
  const at = find(text, query);
  if (!at) return { before: text, match: "", after: "" };
  return {
    before: text.slice(0, at[0]),
    match: text.slice(at[0], at[1]),
    after: text.slice(at[1]),
  };
}

/** How much may come before the match, so that it is still seen in a narrow pane. */
const LEAD = 30;
const TAIL = 160;

function shorten(line: Line): Line {
  let { before, after } = line;
  if (before.length > LEAD + 8) {
    let cut = before.length - LEAD;
    const space = before.indexOf(" ", cut);
    if (space >= 0 && space < before.length - 8) cut = space + 1;
    // Never half of a character that takes two places.
    else if (/[\udc00-\udfff]/.test(before.charAt(cut))) cut += 1;
    before = `…${before.slice(cut)}`;
  }
  if (after.length > TAIL) after = after.slice(0, TAIL).replace(/[\ud800-\udbff]$/, "");
  return { before, match: line.match, after };
}

/** The first line of the text that holds the words, or else the first line. */
export function matchingLine(body: string, query: string): Line {
  const lines = body.split("\n").map(plain).filter(Boolean);
  const found = lines.find((line) => find(line, query));
  return shorten(split(found ?? lines[0] ?? "", query));
}
