/** Where a passage starts and ends in a page. */
export interface Span {
  from: number;
  to: number;
}

/**
 * Finds the passage a reply is about. Once its place is known it has to be there:
 * words that read the same somewhere else are another passage. Without a place, as
 * after a restart, it has to be the only one like it.
 */
export function findPassage(text: string, original: string, place: Span | null): Span | null {
  if (!original) return null;
  // All of it was deleted. What moved up into its place is not it.
  if (place && place.from === place.to) return null;
  const span = (from: number) => ({ from, to: from + original.length });
  if (place && text.startsWith(original, place.from)) return span(place.from);
  const start = place ? Math.max(0, place.from - original.length + 1) : 0;
  const end = place?.to ?? text.length;
  const all: Span[] = [];
  for (let at = text.indexOf(original, start); at >= 0 && at < end; ) {
    all.push(span(at));
    if (all.length > 1) return null;
    at = text.indexOf(original, at + 1);
  }
  return all[0] ?? null;
}

const STARTS_BLOCK = /^\s*(?:[-*+>#|]|\d+[.)]|```|~~~)/;
/** The lines of a quote or a table belong together. */
const RUN = /^\s*([>|])/;
const FENCE = /^(?:[ \t]*>)*[ \t]*(`{3,}(?!.*`)|~{3,})(.*)$/;

/** Whether a line goes on with what the line above it began. */
function goesOn(above: string, line: string): boolean {
  if (!line.trim()) return false;
  const run = RUN.exec(line)?.[1];
  return run ? run === RUN.exec(above)?.[1] : !STARTS_BLOCK.test(line);
}

const lineEnd = (text: string, at: number) => {
  const end = text.indexOf("\n", at);
  return end < 0 ? text.length : end;
};
const lineStart = (text: string, at: number) => (at > 0 ? text.lastIndexOf("\n", at - 1) + 1 : 0);

/** The code block around a position, with its fences. */
function codeAround(text: string, at: number): Span | null {
  let open: { from: number; sign: string } | null = null;
  for (let from = 0; from <= text.length; ) {
    const to = lineEnd(text, from);
    const [, sign = "", more = ""] = FENCE.exec(text.slice(from, to)) ?? [];
    if (sign && !open) open = { from, sign };
    else if (open && sign.startsWith(open.sign) && !more.trim()) {
      if (at <= to) return { from: open.from, to };
      open = null;
    }
    if (!open && at <= to) return null;
    from = to + 1;
  }
  return open && { from: open.from, to: text.length };
}

/** The paragraph, quote, table or code block around a position. An empty line is on its own. */
export function paragraphAround(text: string, at: number): Span {
  const code = codeAround(text, at);
  if (code) return code;
  let from = lineStart(text, at);
  let to = lineEnd(text, at);
  if (!text.slice(from, to).trim()) return { from, to };
  for (let line = text.slice(from, to); to < text.length; ) {
    const end = lineEnd(text, to + 1);
    const next = text.slice(to + 1, end);
    if (!goesOn(line, next)) break;
    line = next;
    to = end;
  }
  for (let line = text.slice(from, lineEnd(text, from)); from > 0; ) {
    const start = lineStart(text, from - 1);
    const above = text.slice(start, from - 1);
    if (!above.trim() || FENCE.test(above) || !goesOn(above, line)) break;
    line = above;
    from = start;
  }
  return { from, to };
}

/** Where text put below a position goes, so that it never splits what is there. */
export const paragraphEnd = (text: string, at: number): number => paragraphAround(text, at).to;

/** The passage without the spaces and line breaks around it. */
export function trimmed(text: string, { from, to }: Span): Span {
  const part = text.slice(from, to);
  const start = from + (part.length - part.trimStart().length);
  return {
    from: Math.min(start, to),
    to: Math.max(start, to - (part.length - part.trimEnd().length)),
  };
}

/** Text of its own paragraphs at a position, with the empty lines Markdown needs around it. */
export function asParagraphs(text: string, at: number, insert: string): string {
  const before = text.slice(0, at);
  const after = text.slice(at);
  const gap = (have: string, edge: RegExp) => {
    if (!have.trim()) return "";
    return "\n".repeat(Math.max(0, 2 - (edge.exec(have)?.[0].match(/\n/g)?.length ?? 0)));
  };
  return gap(before, /\s*$/) + insert.trim() + gap(after, /^\s*/);
}
