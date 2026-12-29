import type { Note } from "../../lib/contracts";
import type { MenuItem } from "../../ui";
import { addContext, focusComposer, noteToAttachment } from "../conversation";
import { showPanel } from "../shell/view";
import { isTemplate } from "./cards";
import { duplicatePage, placePage, plainPages, setTemplate, templatePages } from "./linked";
import { deletePage, exportPages, movePage, nameOf, notebooks } from "./pages";

/** What can be done with a page as a whole. Used by the page itself and by its row. */
export function pageMenu(note: Note): MenuItem[] {
  const template = isTemplate(note.id);
  const listed = template ? templatePages() : plainPages();
  const at = listed.findIndex((p) => p.id === note.id);
  const others = notebooks.filter((b) => b.id !== note.notebookId);
  const move = (by: number) => void placePage(note, at + by);
  return [
    {
      label: "Add to conversation",
      icon: "agent",
      onSelect: () => {
        showPanel("agent");
        addContext(noteToAttachment(note));
        focusComposer();
      },
    },
    "separator",
    { label: "Duplicate", icon: "copy", onSelect: () => void duplicatePage(note) },
    {
      label: template ? "Stop using as a template" : "Use as a template",
      onSelect: () => void setTemplate(note, !template),
    },
    "separator",
    { label: "Move up", hint: "Alt+Up", disabled: at <= 0, onSelect: () => move(-1) },
    {
      label: "Move down",
      hint: "Alt+Down",
      disabled: at < 0 || at >= listed.length - 1,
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
