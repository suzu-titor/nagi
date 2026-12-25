/** How the person wants to write, from Settings. */
import { session, settings, workspace } from "../../lib/app-state";
import { WRITING, type Writing } from "../../lib/prefs/use";

export const writing = (): Writing => settings()?.writing ?? WRITING;

/**
 * The notebook that new pages go into when nothing else was chosen: the one of the research
 * that is open, the one from Settings, or the one that is open. Null leaves it to the caller.
 */
export function usualNotebook(books: readonly { id: string }[]): string | null {
  const there = (id: string | null | undefined) => (books.some((b) => b.id === id) ? id : null);
  const studying = session.layout === "research" && session.research.id !== null;
  const open = there(session.openNotebookId);
  const chosen = there(writing().defaultNotebooks[workspace()?.id ?? ""]);
  return (studying ? (open ?? chosen) : (chosen ?? open)) ?? null;
}
