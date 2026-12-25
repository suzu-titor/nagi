import { type Command, CommandPalette } from "../../ui";
import { previewOf } from "../notebook/library";
import { nameOf } from "../notebook/pages";
import { searching, setSearching } from "./dialog-state";
import { openResearch } from "./place";
import { latest, openLibrary, openNotebook } from "./Recent";
import { all, saved } from "./state";

/** Research, notebooks and sources by name. The words inside pages are the library's to search. */
export function Finder() {
  const commands = (): Command[] => [
    ...all.map((r) => ({
      id: r.id,
      label: r.title,
      group: "Research",
      icon: "research" as const,
      detail: r.question,
      run: () => void openResearch(r.id),
    })),
    ...latest().map((b) => ({
      id: b.id,
      label: nameOf(b),
      group: "Notebooks",
      icon: "notebook" as const,
      detail: previewOf(b.id)?.title,
      run: () => openNotebook(b.id),
    })),
    ...saved.map((s) => ({
      id: s.id,
      label: s.title,
      group: "Sources",
      icon: "file" as const,
      detail: all.find((r) => r.id === s.researchId)?.title,
      run: () => void openResearch(s.researchId, { view: "reader", sourceId: s.id }),
    })),
  ];
  return (
    <CommandPalette
      open={searching()}
      label="Search research, notebooks and sources"
      commands={commands()}
      fallback={(words) => ({
        id: "pages",
        label: `Look for “${words}” in every page`,
        group: "Pages",
        icon: "search",
        run: () => openLibrary(words),
      })}
      onClose={() => setSearching(false)}
    />
  );
}
