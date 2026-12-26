/** The welcome's own rules and sentences, apart from how it looks. */
import type { BringSource, Brought } from "../../lib/commands/system";
import type { Sun } from "../sky";

export const STEPS = ["hello", "bring", "passwords", "look", "rest", "done"] as const;
export type Step = (typeof STEPS)[number];

/** A day passes on the way: the sun over each step. The last one has the real sky. */
export const SUNS: Record<Step, Sun | null> = {
  hello: { altitude: 0, rising: true },
  bring: { altitude: 7, rising: true },
  passwords: { altitude: 40, rising: true },
  look: { altitude: 8, rising: false },
  rest: { altitude: -1, rising: false },
  done: null,
};

const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

export const bookmarksOf = (n: number) => (n ? count(n, "bookmark") : "History only");

/** The browser with the most to bring is most likely the one that was used. */
export function likely(sources: BringSource[]): string[] {
  const most = [...sources].sort((a, b) => b.bookmarks - a.bookmarks)[0];
  return most ? [most.id] : [];
}

/** What came over, in a sentence. */
export function sayBrought({ bookmarks, known, visits }: Brought): string {
  const had =
    known === 1 ? "1 was here already" : `${known.toLocaleString("en")} were here already`;
  const parts = [
    bookmarks ? count(bookmarks, "bookmark") : "",
    visits ? count(visits, "page of history", "pages of history") : "",
  ].filter(Boolean);
  if (!parts.length)
    return known ? "Those bookmarks were all here already." : "There was nothing to bring.";
  const all = bookmarks + visits;
  return `${parts.join(" and ")} ${all === 1 ? "is" : "are"} in Nagi now${known ? `, and ${had}` : ""}.`;
}
