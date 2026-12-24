import type { Note } from "../../lib/contracts";
import type { MenuItem } from "../../ui";
import { deletePage, exportPages, movePage, nameOf, notebooks, pages } from "./pages";

/** What can be done with a page as a whole. Used by the page itself and by its row. */
export function pageMenu(note: Note): MenuItem[] {
  const at = pages.findIndex((p) => p.id === note.id);
  const others = notebooks.filter((b) => b.id !== note.notebookId);
  const move = (by: number) => void movePage(note, note.notebookId, at + by);
  return [
    { label: "Move up", hint: "Alt+Up", disabled: at <= 0, onSelect: () => move(-1) },
    {
      label: "Move down",
      hint: "Alt+Down",
      disabled: at < 0 || at >= pages.length - 1,
      onSelect: () => move(1),
    },
    ...(others.length ? ["separator" as const, { heading: "Move to another notebook" }] : []),
    ...others.map((book) => ({
      label: nameOf(book),
      icon: "notebook" as const,
      onSelect: () => void movePage(note, book.id, null),
    })),
    "separator",
    {
      label: "Export this notebook…",
      onSelect: () => void exportPages(note.workspaceId, note.notebookId),
    },
    { label: "Export all notebooks…", onSelect: () => void exportPages(note.workspaceId, null) },
    "separator",
    { label: "Delete page", icon: "trash", onSelect: () => void deletePage(note) },
  ];
}
