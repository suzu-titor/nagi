import { createSignal, Show } from "solid-js";
import type { Notebook } from "../../../lib/contracts";
import { call } from "../../../lib/ipc";
import { Button, Dialog, type MenuItem } from "../../../ui";
import {
  type Cover as CoverChoice,
  createNotebook,
  deleteNotebook,
  exportPages,
  nameOf,
  notebooks,
  setNotebooks,
  tell,
  updateNotebook,
} from "../pages";
import { count } from "./dates";
import { NotebookDialog } from "./NotebookDialog";

export function DeleteBook(props: { book: Notebook; onClose: () => void; onDelete: () => void }) {
  return (
    <Dialog
      open
      title="Delete this notebook?"
      onClose={props.onClose}
      footer={
        <>
          <Button kind="quiet" autofocus onClick={() => props.onClose()}>
            Keep it
          </Button>
          <Button kind="danger" onClick={() => props.onDelete()}>
            Delete notebook
          </Button>
        </>
      }
    >
      <p>
        “{nameOf(props.book)}” will be deleted with its {count(props.book.pages)}. You can undo it
        for a few seconds.
      </p>
    </Dialog>
  );
}

/** A notebook that is being made, changed or deleted somewhere other than in the library. */
const [editingBook, setEditingBook] = createSignal<Notebook | "new" | null>(null);
const [deletingBook, setDeletingBook] = createSignal<Notebook | null>(null);

export { setDeletingBook, setEditingBook };

/** Marks a notebook as a favourite, or no longer. */
async function favorite(book: Notebook): Promise<void> {
  const { id, workspaceId } = book;
  const now = !book.favorite;
  try {
    await call("notebook_set_favorite", { workspaceId, id, favorite: now });
    setNotebooks((b) => b.id === id, "favorite", now);
  } catch (cause) {
    tell(cause, "The notebook could not be changed.");
  }
}

/** What can be done with a notebook on the home of Research. The library has the same words. */
export const bookMenu = (book: Notebook, open: () => void, beside: () => void): MenuItem[] => [
  { label: "Open", icon: "notebook", onSelect: open },
  { label: "Open beside a page", icon: "split", onSelect: beside },
  {
    label: book.favorite ? "Remove from favorites" : "Add to favorites",
    icon: "star",
    onSelect: () => void favorite(book),
  },
  "separator",
  { label: "Edit title and cover", icon: "edit", onSelect: () => setEditingBook(book) },
  { label: "Export pages…", onSelect: () => void exportPages(book.workspaceId, book.id) },
  "separator",
  {
    label: "Delete notebook",
    icon: "trash",
    danger: true,
    onSelect: () => (book.pages > 0 ? setDeletingBook(book) : void deleteNotebook(book)),
  },
];

export function BookDialogs(props: { workspaceId: string; onMade: (id: string) => void }) {
  const save = async (cover: CoverChoice) => {
    const book = editingBook();
    if (!book) return false;
    try {
      if (book === "new") props.onMade((await createNotebook(props.workspaceId, cover)).id);
      else await updateNotebook(book, cover);
      setEditingBook(null);
      return true;
    } catch (cause) {
      tell(cause, "The notebook could not be saved.");
      return false;
    }
  };
  return (
    <>
      <Show when={editingBook()} keyed>
        {(book) => (
          <NotebookDialog
            book={book === "new" ? undefined : book}
            books={notebooks}
            onClose={() => setEditingBook(null)}
            onSave={save}
          />
        )}
      </Show>
      <Show when={deletingBook()} keyed>
        {(book) => (
          <DeleteBook
            book={book}
            onClose={() => setDeletingBook(null)}
            onDelete={() => {
              setDeletingBook(null);
              void deleteNotebook(book);
            }}
          />
        )}
      </Show>
    </>
  );
}
