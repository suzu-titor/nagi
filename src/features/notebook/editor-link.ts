import type { Note, PageSource } from "../../lib/contracts";
import { fitted } from "./cite";
import { editPage, withLatest } from "./pages";
import { asParagraphs } from "./passage";

/** What the editor offers once it has loaded. The rest of Nagi must not pull it in. */
export interface EditorLink {
  /** Puts text into a page that has been open here. False when it has not. */
  insert(note: Note, text: string, sources: PageSource[], at: "cursor" | "end"): boolean;
  /** Ticks a task in the text the editor keeps for a page that is only being read. */
  tick(note: Note, at: number): void;
  /** Whether the person has put the cursor somewhere in this page. */
  hasCaret(noteId: string): boolean;
  /** Forgets undo history, for example when the project changes. */
  clear(): void;
  /** Opens the question box on what is selected in the editor around this element, if any. */
  asker(inside: Element): (() => void) | undefined;
}

let link: EditorLink | null = null;
export const setEditorLink = (next: EditorLink) => {
  link = next;
};
export const editorLink = () => link;

/** Ticks a task, or takes the tick back. `at` is the character inside its brackets. */
export function tickTask(note: Note, at: number): void {
  const now = withLatest(note);
  link?.tick(now, at);
  const mark = now.body.charAt(at) === " " ? "x" : " ";
  editPage(note, { body: now.body.slice(0, at) + mark + now.body.slice(at + 1) });
}

/** Adds text to any page, through the editor when that has the page so it can be undone. */
export function addToPage(
  note: Note,
  text: string,
  offered: PageSource[],
  at: "cursor" | "end",
): void {
  const now = withLatest(note);
  const { body, sources } = fitted(text, offered, now.sources);
  if (link?.insert(note, body, sources, at)) return;
  const before = now.body.trimEnd();
  editPage(note, { body: `${before}${asParagraphs(before, before.length, body)}` }, sources);
}
