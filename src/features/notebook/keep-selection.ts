import { session, workspace } from "../../lib/app-state";
import type { Note, SelectionCapture } from "../../lib/contracts";
import { AppError } from "../../lib/ipc";
import { sourceId } from "../conversation";
import { charCount, MAX_TITLE_CHARS } from "./limits";
import { createPage, notebooks, openPage } from "./pages";
import { usualNotebook } from "./writing";

const MAX_EXCERPT_CHARS = 2_000;

export function passageToMarkdown(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").trimEnd().split("\n");
  return lines.map((line) => (line.length === 0 ? ">" : `> ${line}`)).join("\n");
}

export function titleFromPassage(text: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  let title = words.slice(0, 8).join(" ");
  if (charCount(title) > MAX_TITLE_CHARS) {
    title = [...title].slice(0, MAX_TITLE_CHARS).join("");
  }
  return title || "Kept passage";
}

/**
 * Makes a page in the open notebook from a passage the native host captured. A page that
 * is open stays open, because someone may be writing in it.
 */
export async function keepSelection(capture: SelectionCapture): Promise<Note> {
  const current = workspace();
  if (!current) throw new AppError("invalid", "Open a project before keeping a passage.");
  const id = sourceId();
  const excerpt = [...capture.text.trim()].slice(0, MAX_EXCERPT_CHARS).join("");
  const note = await createPage({
    workspaceId: current.id,
    notebookId: usualNotebook(notebooks) ?? session.openNotebookId,
    title: titleFromPassage(capture.text),
    body: `${passageToMarkdown(capture.text)}[^${id}]\n`,
    sources: [{ ...capture.source, id, excerpt }],
  });
  const free = workspace()?.id === current.id && !session.openNoteId;
  if (free) openPage(note.notebookId, note.id);
  return note;
}
