import { createSignal, Show } from "solid-js";
import type { Notebook } from "../../../lib/contracts";
import { Button, Dialog, Icon, IconButton, Segmented } from "../../../ui";
import {
  type Cover as CoverChoice,
  createNotebook,
  deleteNotebook,
  exportPages,
  nameOf,
  notebooks,
  tell,
  updateNotebook,
} from "../pages";
import { count } from "./dates";
import { NotebookDialog } from "./NotebookDialog";
import { Results } from "./Results";
import { Shelf, type View } from "./Shelf";
import { createSearch } from "./search";

const VIEW_KEY = "nagi.notebooks.view";

/** Storage can be refused; the view is then only remembered until the app closes. */
function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "covers";
  } catch {
    return "covers";
  }
}

function keepView(view: View): void {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Not remembered, which is harmless.
  }
}

/** Every notebook of the project. `notebooks` is loaded by the surface around it. */
export function Library(props: {
  workspaceId: string;
  /** The pane is beside a page. The layout follows its width, so nothing here needs it. */
  compact: boolean;
  /** Hides the notebook, where there is something behind it. */
  onClose?: () => void;
  onOpen: (notebookId: string, noteId?: string) => void;
}) {
  let root!: HTMLElement;
  let field: HTMLInputElement | undefined;
  const [view, setView] = createSignal<View>(savedView());
  /** "new", a notebook being edited, or nothing. */
  const [editing, setEditing] = createSignal<Notebook | "new" | null>(null);
  /** A notebook with pages, and its place on the shelf, while the person decides. */
  const [deleting, setDeleting] = createSignal<{ book: Notebook; at: number } | null>(null);
  const search = createSearch(() => props.workspaceId);

  const choose = (next: View) => {
    search.setQuery("");
    setView(next);
    keepView(next);
  };

  const save = async (cover: CoverChoice) => {
    const target = editing();
    const workspaceId = props.workspaceId;
    try {
      if (target === "new") {
        const made = await createNotebook(workspaceId, cover);
        setEditing(null);
        props.onOpen(made.id);
      } else if (target) {
        await updateNotebook(target, cover);
        setEditing(null);
      }
      return true;
    } catch (cause) {
      const fallback =
        target === "new" ? "The notebook could not be made." : "The notebook could not be changed.";
      tell(cause, fallback);
      return false;
    }
  };

  const askDelete = (book: Notebook, at: number) => {
    if (book.pages > 0) setDeleting({ book, at });
    else void remove(book, at);
  };
  const remove = async (book: Notebook, at: number) => {
    setDeleting(null);
    await deleteNotebook(book);
    // The book that had the keyboard is gone, so it moves to the one that took its place.
    const held = document.activeElement;
    if (held && held !== document.body) return;
    const left = root.querySelectorAll<HTMLElement>("[data-open]");
    left[Math.min(at, left.length - 1)]?.focus();
  };

  const searchKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && search.query()) {
      // Only clears the search; the next Escape may close the pane.
      event.preventDefault();
      event.stopPropagation();
      search.setQuery("");
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      root.querySelector<HTMLElement>(".lib-hit, [data-open][tabindex='0']")?.focus();
    }
  };

  return (
    <section ref={root} class="nb-library" aria-label="Notebooks">
      <Show when={props.onClose}>
        {(close) => (
          <header class="lib-bar">
            <IconButton icon="close" size={14} label="Hide notebook" onClick={() => close()()} />
          </header>
        )}
      </Show>
      <div class="lib-scroll">
        <div class="lib">
          <header class="lib-head">
            <h1>Notebooks</h1>
            <Show when={notebooks.length > 0}>
              <label class="lib-search">
                <Icon name="search" size={14} />
                <input
                  ref={field}
                  type="text"
                  aria-label="Search all pages"
                  placeholder="Search all pages"
                  autocomplete="off"
                  spellcheck={false}
                  maxLength={200}
                  value={search.query()}
                  onInput={(e) => search.setQuery(e.currentTarget.value)}
                  onKeyDown={searchKey}
                />
              </label>
              <Segmented
                label="Show notebooks as"
                look="text"
                value={view()}
                options={[
                  { value: "covers", label: "Covers" },
                  { value: "list", label: "List" },
                ]}
                onChange={choose}
              />
              <Button kind="primary" icon="plus" onClick={() => setEditing("new")}>
                New notebook
              </Button>
            </Show>
          </header>
          <Show
            when={notebooks.length > 0}
            fallback={
              <div class="lib-empty">
                <div class="lib-blank" aria-hidden="true" />
                <div>
                  <h2>Make your first notebook</h2>
                  <p>Keep passages, answers and drafts for this project.</p>
                  <Button kind="primary" data-open onClick={() => setEditing("new")}>
                    New notebook
                  </Button>
                </div>
              </div>
            }
          >
            <Show
              when={search.searching()}
              fallback={
                <Shelf
                  books={notebooks}
                  view={view()}
                  onOpen={(book) => props.onOpen(book.id)}
                  onEdit={setEditing}
                  onDelete={askDelete}
                  onExport={(book) => void exportPages(book.workspaceId, book.id)}
                  onNew={() => setEditing("new")}
                />
              }
            >
              <Results
                found={search.found()}
                failed={search.failed()}
                books={notebooks}
                onOpen={(page) => props.onOpen(page.notebookId, page.id)}
                onLeave={() => field?.focus()}
              />
            </Show>
          </Show>
        </div>
      </div>
      <Show when={deleting()} keyed>
        {({ book, at }) => (
          <Dialog
            open
            title="Delete this notebook?"
            onClose={() => setDeleting(null)}
            footer={
              <>
                <Button kind="quiet" autofocus onClick={() => setDeleting(null)}>
                  Keep it
                </Button>
                <Button kind="danger" onClick={() => void remove(book, at)}>
                  Delete notebook
                </Button>
              </>
            }
          >
            <p>
              “{nameOf(book)}” will be deleted with its {count(book.pages)}. You can undo it for a
              few seconds.
            </p>
          </Dialog>
        )}
      </Show>
      <Show when={editing()} keyed>
        {(target) => (
          <NotebookDialog
            book={target === "new" ? undefined : target}
            books={notebooks}
            onClose={() => setEditing(null)}
            onSave={save}
          />
        )}
      </Show>
    </section>
  );
}
