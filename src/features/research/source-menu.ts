import type { ResearchSource } from "../../lib/commands/research";
import type { MenuItem } from "../../ui";
import { askAcross } from "./ask";
import { openLive, readAgain, reading } from "./collect";
import { setEditingSource, setNaming } from "./dialog-state";
import { attempt, deleteSource, folders, moveSource, sources, updateSource } from "./state";

const inFolder = (folderId: string | null) => sources.filter((s) => s.folderId === folderId);

/** Moves a source one place among its neighbours. False at the end of the list. */
export function step(source: ResearchSource, by: number): boolean {
  const group = inFolder(source.folderId);
  const to = group.findIndex((s) => s.id === source.id) + by;
  if (to < 0 || to >= group.length) return false;
  void place(source, source.folderId, to);
  return true;
}
export const place = (source: ResearchSource, folderId: string | null, at: number | null) =>
  attempt("The source could not be moved.", () => moveSource(source.id, folderId, at));

/** What can be done with one source, from its row and from the reader. */
export function sourceMenu(source: ResearchSource): MenuItem[] {
  const group = inFolder(source.folderId);
  const at = group.findIndex((s) => s.id === source.id);
  const others = folders.filter((f) => f.id !== source.folderId);
  return [
    {
      label: "Add to conversation",
      icon: "agent",
      hint: "A",
      disabled: !source.characters,
      onSelect: () => void askAcross([source]),
    },
    ...(source.url
      ? [
          {
            label: "Open the live page",
            icon: "browse" as const,
            onSelect: () =>
              void attempt("The page could not be opened.", () => openLive(source.url ?? "")),
          },
        ]
      : []),
    ...(source.kind === "selection"
      ? []
      : [
          {
            label: source.characters ? "Read again" : "Read now",
            icon: "reload" as const,
            disabled: reading[source.id] === true,
            onSelect: () => void readAgain(source),
          },
        ]),
    {
      label: source.read ? "Mark as unread" : "Mark as read",
      icon: "check",
      onSelect: () =>
        void attempt("It could not be changed.", () =>
          updateSource(source, { read: !source.read }),
        ),
    },
    { label: "Title and tags…", icon: "edit", onSelect: () => setEditingSource(source) },
    "separator",
    {
      label: "Move up",
      hint: "Alt+Up",
      disabled: at <= 0,
      onSelect: () => void step(source, -1),
    },
    {
      label: "Move down",
      hint: "Alt+Down",
      disabled: at === group.length - 1,
      onSelect: () => void step(source, 1),
    },
    ...others.map((f) => ({
      label: `Move to ${f.name}`,
      icon: "folder" as const,
      onSelect: () => void place(source, f.id, null),
    })),
    ...(source.folderId
      ? [{ label: "Take out of the folder", onSelect: () => void place(source, null, null) }]
      : []),
    {
      label: "Move to a new folder…",
      icon: "plus",
      onSelect: () =>
        setNaming({ folder: null, made: (folder) => void place(source, folder.id, null) }),
    },
    "separator",
    {
      label: "Remove from the list",
      icon: "trash",
      onSelect: () => void attempt("The source could not be removed.", () => deleteSource(source)),
    },
  ];
}
