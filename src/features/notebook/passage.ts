/** Where a passage starts and ends in a page. */
export interface Span {
  from: number;
  to: number;
}

/**
 * Finds the passage a reply is about. It has to be the one that was asked
 * about: at the place it was followed to, or else the only one like it.
 */
export function findPassage(text: string, original: string, near: Span | null): Span | null {
  if (!original) return null;
  const span = (from: number) => ({ from, to: from + original.length });
  if (near && text.startsWith(original, near.from)) return span(near.from);
  const all: Span[] = [];
  for (let at = text.indexOf(original); at >= 0; at = text.indexOf(original, at + 1)) {
    all.push(span(at));
  }
  if (all.length === 1) return all[0] as Span;
  const touching = near ? all.filter((s) => s.from <= near.to && s.to >= near.from) : [];
  return touching.length === 1 ? (touching[0] as Span) : null;
}

const STARTS_BLOCK = /^\s*(?:[-*+>#|]|\d+[.)]|```|~~~)/;

/** The end of the paragraph around a position, so text put below never splits it. */
export function paragraphEnd(text: string, at: number): number {
  const lineEnd = (from: number) => {
    const end = text.indexOf("\n", from);
    return end < 0 ? text.length : end;
  };
  let end = lineEnd(at);
  while (end < text.length) {
    const next = text.slice(end + 1, lineEnd(end + 1));
    if (!next.trim() || STARTS_BLOCK.test(next)) break;
    end = lineEnd(end + 1);
  }
  return end;
}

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
