import { createSignal, Show } from "solid-js";
import type { Notebook } from "../../../lib/contracts";
import { Button, Dialog, type MenuItem } from "../../../ui";
import {
  archiveNotebook,
  attachNotebookToConversation,
  type Cover as CoverChoice,
  createNotebook,
  deleteNotebook,
  exportPages,
  hideNotebook,
  nameOf,
  notebooks,
  pinNotebook,
  tell,
  updateNotebook,
} from "../pages";
import { count } from "./dates";
import { NotebookDialog } from "./NotebookDialog";
import { TransferDialog } from "./TransferDialog";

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

/** A notebook that is being made, changed, transferred or deleted somewhere other than in the library. */
const [editingBook, setEditingBook] = createSignal<Notebook | "new" | null>(null);
const [deletingBook, setDeletingBook] = createSignal<Notebook | null>(null);
const [transferringBook, setTransferringBook] = createSignal<{
  book: Notebook;
  mode: "move" | "copy";
} | null>(null);

export { setDeletingBook, setEditingBook, setTransferringBook, transferringBook };

/** The same words wherever a notebook has a menu. */
export const unseenItem = (book: Notebook): MenuItem => ({
  label: book.hiddenFromAi ? "Let AI see it" : "Hide from AI",
  icon: book.hiddenFromAi ? "eye" : "unseen",
  onSelect: () => void hideNotebook(book, !book.hiddenFromAi),
});

/** What can be done with a notebook in the bag and inside Research. */
export const bookMenu = (
  book: Notebook,
  open: () => void,
  beside: () => void,
  extra?: {
    onMoveEarlier?: () => void;
    onMoveLater?: () => void;
  },
): MenuItem[] => {
  const pinned = book.pinned ?? book.favorite;
  return [
    { label: "Open", icon: "notebook", onSelect: open },
    { label: "Open beside a page", icon: "split", onSelect: beside },
    {
      label: "Add to conversation",
      icon: "agent",
      onSelect: () => void attachNotebookToConversation(book),
    },
    "separator",
    {
      label: pinned ? "Unpin" : "Pin to front",
      icon: "star",
      hint: "P",
      onSelect: () => void pinNotebook(book, !pinned),
    },
    ...(extra?.onMoveEarlier ? [{ label: "Move earlier", onSelect: extra.onMoveEarlier }] : []),
    ...(extra?.onMoveLater ? [{ label: "Move later", onSelect: extra.onMoveLater }] : []),
    {
      label: "Edit title and cover",
      icon: "edit",
      hint: "F2",
      onSelect: () => setEditingBook(book),
    },
    unseenItem(book),
    "separator",
    {
      label: "Move to another project…",
      icon: "folder",
      onSelect: () => setTransferringBook({ book, mode: "move" }),
    },
    {
      label: "Copy to another project…",
      icon: "copy",
      onSelect: () => setTransferringBook({ book, mode: "copy" }),
    },
    { label: "Export pages…", onSelect: () => void exportPages(book.workspaceId, book.id) },
    "separator",
    {
      label: book.archived ? "Restore from archive" : "Archive",
      icon: "archive",
      onSelect: () => void archiveNotebook(book, !book.archived),
    },
    {
      label: "Delete notebook",
      icon: "trash",
      danger: true,
      hint: "Delete",
      onSelect: () => (book.pages > 0 ? setDeletingBook(book) : void deleteNotebook(book)),
    },
  ];
};

export function BookDialogs(props: {
  workspaceId: string;
  onMade: (id: string) => void;
  onTransferred?: () => void;
}) {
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
      <Show when={transferringBook()} keyed>
        {(req) => (
          <TransferDialog
            book={req.book}
            initialMode={req.mode}
            onClose={() => setTransferringBook(null)}
            onDone={() => props.onTransferred?.()}
          />
        )}
      </Show>
    </>
  );
}
