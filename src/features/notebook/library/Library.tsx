import { For, Show } from "solid-js";
import { Button } from "../../../ui";
import { createNotebook, nameOf, notebooks, tell } from "../pages";
import { MiniCover } from "./MiniCover";

/** Every notebook of the project. `notebooks` is loaded by the surface around it. */
export function Library(props: {
  workspaceId: string;
  compact: boolean;
  /** Hides the notebook, where there is something behind it. */
  onClose?: () => void;
  onOpen: (notebookId: string, noteId?: string) => void;
}) {
  const make = async () => {
    try {
      const cover = { title: "Notes", color: "sand", symbol: "book" } as const;
      props.onOpen((await createNotebook(props.workspaceId, cover)).id);
    } catch (cause) {
      tell(cause, "The notebook could not be made.");
    }
  };
  return (
    <section
      class="nb-library"
      aria-label="Notebooks"
      data-compact={props.compact ? "" : undefined}
    >
      <Show
        when={notebooks.length > 0}
        fallback={
          <>
            <h1>Make your first notebook</h1>
            <p>Keep passages, answers and drafts for this project.</p>
            <Button kind="primary" onClick={() => void make()}>
              New notebook
            </Button>
          </>
        }
      >
        <header>
          <h1>Notebooks</h1>
          <Button kind="primary" onClick={() => void make()}>
            New notebook
          </Button>
        </header>
        <For each={notebooks}>
          {(book) => (
            <button type="button" class="nb-library-row" onClick={() => props.onOpen(book.id)}>
              <MiniCover notebook={book} width={28} />
              <b>{nameOf(book)}</b>
              <small>{book.pages === 1 ? "1 page" : `${book.pages} pages`}</small>
            </button>
          )}
        </For>
      </Show>
    </section>
  );
}
