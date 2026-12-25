import { session } from "../../lib/app-state";
import type { Research } from "../../lib/commands/research";
import type { MenuItem } from "../../ui";
import { setEditing } from "./dialog-state";
import { goHome } from "./place";
import { attempt, deleteResearch, favoriteResearch, updateResearch } from "./state";

const change = (research: Research, patch: Parameters<typeof updateResearch>[1]) =>
  void attempt("The research could not be changed.", () => updateResearch(research, patch));

/** What can be done with a whole research, from its start and from the home. */
export function researchMenu(research: Research): MenuItem[] {
  const done = research.status === "done";
  return [
    {
      label: "Edit title, question and cover…",
      icon: "edit",
      onSelect: () => setEditing(research),
    },
    {
      label: research.favorite ? "Remove from favorites" : "Add to favorites",
      icon: "star",
      onSelect: () =>
        void attempt("The research could not be changed.", () => favoriteResearch(research)),
    },
    {
      label: done ? "Go on with it" : "Mark as done",
      icon: done ? "reload" : "check",
      onSelect: () => change(research, { status: done ? "ongoing" : "done" }),
    },
    {
      label: research.archived ? "Take out of the archive" : "Archive",
      icon: "folder",
      onSelect: () => {
        change(research, { archived: !research.archived });
        if (!research.archived && session.research.id === research.id) goHome();
      },
    },
    "separator",
    {
      label: "Delete",
      icon: "trash",
      danger: true,
      onSelect: () =>
        void attempt("The research could not be deleted.", async () => {
          await deleteResearch({ ...research });
          if (session.research.id === research.id) goHome();
        }),
    },
  ];
}
