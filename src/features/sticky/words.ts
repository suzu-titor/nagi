/** The text of a sticky note as one piece, and as the title and body of the page it is. */
import type { Note } from "../../lib/contracts";
import { charCount, MAX_TITLE_CHARS } from "../notebook/limits";

/** The first line names the page, unless it is too long to be a name. */
export function split(text: string): { title: string; body: string } {
  const end = text.indexOf("\n");
  const first = end < 0 ? text : text.slice(0, end);
  if (!first.trim() || charCount(first) > MAX_TITLE_CHARS) return { title: "", body: text };
  return { title: first, body: end < 0 ? "" : text.slice(end + 1) };
}

export const textOf = ({ title, body }: Pick<Note, "title" | "body">): string =>
  title && body ? `${title}\n${body}` : title || body;

/** Whether two texts are the same note. An empty last line is not kept with it. */
export const sameText = (a: string, b: string) => textOf(split(a)) === textOf(split(b));

/** What to call it where there is room for a few words only. */
export function nameOfNote(note: Pick<Note, "title" | "body">): string {
  const words = textOf(note)
    .replace(/^[\s>#*-]+/, "")
    .split("\n")[0]
    ?.trim();
  return words ? [...words].slice(0, 60).join("") : "Empty note";
}
