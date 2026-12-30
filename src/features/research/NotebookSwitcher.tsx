import { createSignal, onCleanup, onMount } from "solid-js";
import { session, workspace } from "../../lib/app-state";
import type { Notebook } from "../../lib/contracts";
import { type Command, CommandPalette, openMenu } from "../../ui";
import { bookMenu, previewOf, setEditingBook } from "../notebook/library";
import { count } from "../notebook/library/dates";
import { importFolder } from "../notebook/linked";
import { nameOf, notebooks } from "../notebook/pages";
import { goHome, openBag } from "./place";
import { openBeside, openNotebook } from "./Recent";

const [switcherOpen, setSwitcherOpen] = createSignal(false);
export const openNotebookSwitcher = () => setSwitcherOpen(true);

const activeBooks = (): Notebook[] => notebooks.filter((b) => !b.archived);

/** Quick keyboard switcher for notebooks in the project's bag (Ctrl+Shift+B). */
export function NotebookSwitcher() {
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (session.layout !== "research") return;
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSwitcherOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  const commands = (): Command[] => {
    const currentId = session.openNotebookId;
    const workspaceId = workspace()?.id ?? "";
    const books = activeBooks();
    return [
      ...books.map((book) => {
        const pinned = book.pinned ?? book.favorite;
        const last = previewOf(book.id)?.title;
        const parts = [
          book.id === currentId ? "Open now" : "",
          pinned ? "Pinned" : "",
          book.hiddenFromAi ? "Hidden from AI" : "",
          count(book.pages),
          book.sources ? `${book.sources} ${book.sources === 1 ? "source" : "sources"}` : "",
          last ? `Last: ${last}` : "",
        ].filter(Boolean);
        return {
          id: `book:${book.id}`,
          group: pinned ? "Pinned notebooks" : "In the bag",
          label: nameOf(book),
          detail: parts.join(", "),
          icon: "notebook" as const,
          run: () => openNotebook(book.id),
          menu: (at: MouseEvent) =>
            openMenu(
              at,
              nameOf(book),
              bookMenu(
                book,
                () => openNotebook(book.id),
                () => openBeside(book.id),
              ),
            ),
        };
      }),
      {
        id: "bag:open",
        group: "Bag",
        label: "Open the bag",
        icon: "research",
        run: () => openBag(),
      },
      {
        id: "bag:new",
        group: "Bag",
        label: "New notebook…",
        icon: "plus",
        run: () => {
          goHome();
          setEditingBook("new");
        },
      },
      ...(workspaceId
        ? [
            {
              id: "bag:import-obsidian",
              group: "Bag",
              label: "Import Obsidian vault…",
              icon: "folder" as const,
              run: () => void importFolder(workspaceId, "obsidian"),
            },
            {
              id: "bag:import-notion",
              group: "Bag",
              label: "Import Notion export…",
              icon: "folder" as const,
              run: () => void importFolder(workspaceId, "notion"),
            },
          ]
        : []),
    ];
  };

  return (
    <CommandPalette
      open={switcherOpen()}
      label="Switch notebook"
      commands={commands()}
      onClose={() => setSwitcherOpen(false)}
    />
  );
}
