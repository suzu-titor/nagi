import { createSignal } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { Note, SelectionCapture } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { charCount, MAX_TITLE_CHARS } from "./limits";

/** The latest kept note, so an open notebook can show it. */
export const [keptNote, setKeptNote] = createSignal<Note | null>(null);

export function passageToMarkdown(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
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

/** Creates a notebook note from a passage the native host captured. */
export async function keepSelection(capture: SelectionCapture): Promise<Note> {
  const current = workspace();
  if (!current) {
    throw new AppError("invalid", "Open a project before keeping a note.");
  }
  const text = capture.text;
  const note = await call("note_create", {
    workspaceId: current.id,
    title: titleFromPassage(text),
    body: passageToMarkdown(text),
    source: capture.source,
  });
  setKeptNote(note);
  return note;
}
