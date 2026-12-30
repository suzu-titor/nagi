/** The welcome's own rules and sentences, apart from how it looks. */
import type { BringSource, Brought, T3Brought, T3Project } from "../../lib/commands/system";
import type { Imported } from "../../lib/contracts";
import type { Sun } from "../sky";

export const STEPS = ["hello", "providers", "bring", "modes", "done"] as const;
export type Step = (typeof STEPS)[number];

/** A day passes on the way: the sun over each step. The last one has the real sky. */
export const SUNS: Record<Step, Sun | null> = {
  hello: { altitude: 0, rising: true },
  providers: { altitude: 10, rising: true },
  bring: { altitude: 38, rising: true },
  modes: { altitude: 8, rising: false },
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

export const threadsOf = (n: number) => count(n, "thread");
export const messagesOf = (n: number) => (n ? count(n, "message") : "No messages of yours");
/** The threads of a project that are not in Nagi yet and have a place to go to. */
export const canCome = (project: T3Project): string[] =>
  project.here ? project.threads.filter((t) => !t.brought).map((t) => t.id) : [];

/** What of T3 Code is still to come. */
export function sayWaiting(projects: T3Project[] | null): string {
  const from = projects?.map(canCome).filter((ids) => ids.length > 0) ?? [];
  const threads = from.reduce((sum, ids) => sum + ids.length, 0);
  if (threads)
    return `${threadsOf(threads)} in ${count(from.length, "project")}. T3 Code keeps its own.`;
  if (projects?.some((p) => p.threads.some((t) => t.brought))) return "All of them are in Nagi.";
  return "Copy conversations into their projects in Build.";
}

/** What came over from a folder or an export of notes. */
export function sayPages({ pages, notebooks, had, tables, leftOut }: Imported): string {
  if (had && !pages)
    return had === 1 ? "That page is in Nagi already." : "Those pages are in Nagi already.";
  const said = [`${count(pages, "page")} in ${count(notebooks, "notebook")} of Study.`];
  if (tables)
    said.push(
      `${count(tables, "table")} without pages stayed there, since Nagi has no tables like Notion's.`,
    );
  if (leftOut.length) said.push(`Not readable: ${leftOut.slice(0, 3).join(", ")}.`);
  return said.join(" ");
}

/** What came over from T3 Code, where it is, and what did not make it. */
export function sayThreads({ threads, settled, missed, shortened }: T3Brought): string {
  const one = threads === 1;
  const said = [
    threads
      ? `${threadsOf(threads)} ${one ? "is" : "are"} in Nagi now. Find ${one ? "it" : "them"} in Build, under ${one ? "its project" : "their projects"}.`
      : "Nothing came over.",
  ];
  if (settled) {
    said.push(
      settled === threads
        ? `${one ? "It is" : "They are"} under Settled, as in T3 Code.`
        : `${settled.toLocaleString("en")} of them ${settled === 1 ? "is" : "are"} under Settled, as in T3 Code.`,
    );
  }
  if (shortened) {
    said.push(
      one
        ? "It was very long, so only its newest part came."
        : `${threadsOf(shortened)} ${shortened === 1 ? "was" : "were"} very long, so only the newest part came.`,
    );
  }
  if (missed) said.push(`${threadsOf(missed)} could not be found any more.`);
  return said.join(" ");
}
