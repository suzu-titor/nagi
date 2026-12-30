import { createMemo, createSignal, Match, Show, Switch } from "solid-js";
import type { Notebook } from "../../../lib/contracts";
import { Button, Icon, IconButton, openMenu, Segmented } from "../../../ui";
import { NOTES, WallDoor } from "../../sticky";
import { allTags, cards, hasTag, setShownTag, shownTag } from "../cards";
import { importFolder, openToday } from "../linked";
import {
  type Cover as CoverChoice,
  createNotebook,
  deleteNotebook,
  exportPages,
  notebooks,
  openPage,
  tell,
  updateNotebook,
} from "../pages";
import { DeleteBook, setTransferringBook, transferringBook } from "./BookDialogs";
import { MapView } from "./map/MapView";
import { NotebookDialog } from "./NotebookDialog";
import { Results } from "./Results";
import { Shelf } from "./Shelf";
import { createSearch } from "./search";
import { TagPages } from "./TagPages";
import { TagRow } from "./TagRow";
import { TransferDialog } from "./TransferDialog";
import "./tags.css";

type View = "covers" | "list" | "map";

const VIEW_KEY = "nagi.notebooks.view";

/** Storage can be refused; the view is then only remembered until the app closes. */
function savedView(): View {
  try {
    const saved = localStorage.getItem(VIEW_KEY);
    return saved === "list" || saved === "map" ? saved : "covers";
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

  /** What was found, less the pages without the chosen tag. */
  const found = createMemo(() => {
    const [all, tag] = [search.found(), shownTag()];
    if (!all || !tag) return all;
    const tagged = new Set(cards.filter((c) => hasTag(c, tag)).map((c) => c.id));
    return { ...all, pages: all.pages.filter((p) => tagged.has(p.id)) };
  });
  const books = () => notebooks.length > 0;
  /** Words and a tag show pages. Without them the notebooks are there again. */
  const looking = () => search.searching() || shownTag() !== null;
  const mapped = () => books() && !looking() && view() === "map";

  const choose = (next: View) => {
    search.setQuery("");
    setShownTag(null);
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

  const more = (at: HTMLElement) =>
    openMenu(
      at,
      "More for all notebooks",
      [
        { heading: "From Obsidian, Notion or another app" },
        {
          label: "Import a folder of Markdown…",
          icon: "folder",
          onSelect: () => void importFolder(props.workspaceId),
        },
        {
          label: "Import a Notion export…",
          icon: "folder",
          onSelect: () => void importFolder(props.workspaceId, "notion"),
        },
        "separator",
        {
          label: "Export all notebooks…",
          icon: "download",
          onSelect: () => void exportPages(props.workspaceId, null),
        },
      ],
      "end",
    );

  const searchKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && looking()) {
      // Clears the words, then the tag. Only the next Escape may close the pane.
      event.preventDefault();
      event.stopPropagation();
      if (search.query()) search.setQuery("");
      else setShownTag(null);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      root.querySelector<HTMLElement>(".lib-hit, [data-open][tabindex='0'], .map-list")?.focus();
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
        <div class="lib" data-view={mapped() ? "map" : undefined}>
          <header class="lib-head">
            <div class="lib-title">
              <h1>Notebooks</h1>
              <Show when={books()}>
                <Button onClick={() => void openToday()} title="Open the page of today">
                  Today
                </Button>
                <Button icon="plus" aria-label="New notebook" onClick={() => setEditing("new")}>
                  <span>
                    New<span class="lib-wide"> notebook</span>
                  </span>
                </Button>
                <IconButton
                  icon="more"
                  label="More for all notebooks"
                  aria-haspopup="menu"
                  onClick={(e) => more(e.currentTarget)}
                />
              </Show>
            </div>
            <Show when={books()}>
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
              <Show when={allTags().length > 0 || shownTag()}>
                <TagRow />
              </Show>
              <Segmented
                label="Show notebooks as"
                look="text"
                value={view()}
                options={[
                  { value: "covers", label: "Covers" },
                  { value: "list", label: "List" },
                  { value: "map", label: "Map" },
                ]}
                onChange={choose}
              />
            </Show>
          </header>
          <Show when={!looking() && !mapped()}>
            <WallDoor onOpen={() => openPage(null, NOTES)} />
          </Show>
          <Switch>
            <Match when={!books()}>
              <div class="lib-empty">
                <div class="lib-blank" aria-hidden="true" />
                <div>
                  <h2>Make your first notebook</h2>
                  <p>Keep passages, answers and drafts for this project.</p>
                  <Button kind="primary" data-open onClick={() => setEditing("new")}>
                    New notebook
                  </Button>
                  <p class="lib-bring">
                    Pages from Obsidian, Notion or another app come in as a folder of Markdown.
                  </p>
                  <Button icon="folder" onClick={() => void importFolder(props.workspaceId)}>
                    Import a folder…
                  </Button>
                </div>
              </div>
            </Match>
            <Match when={search.searching()}>
              <Results
                found={found()}
                failed={search.failed()}
                books={notebooks}
                tag={shownTag()}
                onOpen={(page) => props.onOpen(page.notebookId, page.id)}
                onLeave={() => field?.focus()}
              />
            </Match>
            <Match when={shownTag()}>
              {(tag) => (
                <TagPages
                  tag={tag()}
                  workspaceId={props.workspaceId}
                  books={notebooks}
                  onOpen={props.onOpen}
                  onLeave={() => field?.focus()}
                />
              )}
            </Match>
            <Match when={view() === "map"}>
              <MapView workspaceId={props.workspaceId} books={notebooks} onOpen={props.onOpen} />
            </Match>
            <Match when={true}>
              <Shelf
                books={notebooks}
                view={view() === "list" ? "list" : "covers"}
                onOpen={(book) => props.onOpen(book.id)}
                onEdit={setEditing}
                onDelete={askDelete}
                onExport={(book) => void exportPages(book.workspaceId, book.id)}
              />
            </Match>
          </Switch>
        </div>
      </div>
      <Show when={deleting()} keyed>
        {({ book, at }) => (
          <DeleteBook
            book={book}
            onClose={() => setDeleting(null)}
            onDelete={() => void remove(book, at)}
          />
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
      <Show when={transferringBook()} keyed>
        {(req) => (
          <TransferDialog
            book={req.book}
            initialMode={req.mode}
            onClose={() => setTransferringBook(null)}
          />
        )}
      </Show>
    </section>
  );
}
