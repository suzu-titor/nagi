/** Reads what is new: CHANGELOG.md, and the plain notes that come with a new version. */

export interface Part {
  heading: string | null;
  /** Lines that are not in a list. */
  words: string[];
  items: { lead: string; rest: string }[];
}
export interface Version {
  version: string;
  date: string;
  parts: Part[];
}

/** The short sentence a line begins with stands for the rest of it. */
function item(line: string): Part["items"][number] {
  const end = line.search(/[.?!] /);
  return end < 0 || end > 72
    ? { lead: "", rest: line }
    : { lead: line.slice(0, end + 1), rest: line.slice(end + 2) };
}

/** A line right above a list is its heading. */
export function readParts(text: string): Part[] {
  const parts: Part[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const begin = (heading: string | null) => {
    const part: Part = { heading, words: [], items: [] };
    parts.push(part);
    return part;
  };
  lines.forEach((line, at) => {
    if (!line) return;
    if (line.startsWith("- ")) {
      (parts.at(-1) ?? begin(null)).items.push(item(line.slice(2).trim()));
      return;
    }
    const next = lines.slice(at + 1).find(Boolean);
    if (line.startsWith("### ") || next?.startsWith("- ")) begin(line.replace(/^#+ /, ""));
    else {
      const last = parts.at(-1);
      (last && !last.items.length ? last : begin(null)).words.push(line);
    }
  });
  return parts;
}

export function readChangelog(text: string): Version[] {
  return text
    .split(/^## /m)
    .slice(1)
    .map((part) => {
      const end = part.search(/\r?\n/);
      const [version = "", ...date] = part.slice(0, end).split(", ");
      return { version, date: date.join(", "), parts: readParts(part.slice(end)) };
    });
}

/** Above zero when `a` is the newer one. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => v.split(".").map((n) => Number.parseInt(n, 10) || 0));
  for (let i = 0; i < 3; i++) {
    const by = (x?.[i] ?? 0) - (y?.[i] ?? 0);
    if (by) return by;
  }
  return 0;
}
