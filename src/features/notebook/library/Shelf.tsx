import { createSignal, For, Show } from "solid-js";
import type { Notebook } from "../../../lib/contracts";
import { IconButton, type MenuItem, openMenu } from "../../../ui";
import { archiveNotebook, attachNotebookToConversation, nameOf, pinNotebook } from "../pages";
import { setTransferringBook, unseenItem } from "./BookDialogs";
import { NotebookCover } from "./Cover";
import { count, day } from "./dates";
import { HiddenMark } from "./HiddenMark";
import { MiniCover } from "./MiniCover";

/** Where an arrow key goes from place `at` in a grid of `total`, `columns` wide. */
function step(key: string, at: number, total: number, columns: number): number | null | undefined {
  const lastRow = Math.floor((total - 1) / columns);
  const to: Record<string, number> = {
    ArrowLeft: at - 1,
    ArrowRight: at + 1,
    ArrowUp: at - columns,
    // From above a short last row, the last book is the nearest one.
    ArrowDown: Math.floor(at / columns) < lastRow ? Math.min(at + columns, total - 1) : total,
    Home: 0,
    End: total - 1,
  };
  const next = to[key];
  if (next === undefined) return undefined;
  return next >= 0 && next < total ? next : null;
}

/** Books are one stop for Tab. The arrow keys move among them. */
export function Shelf(props: {
  books: Notebook[];
  view: "covers" | "list";
  onOpen: (book: Notebook) => void;
  onEdit: (book: Notebook) => void;
  onDelete: (book: Notebook, at: number) => void;
  onExport: (book: Notebook) => void;
}) {
  let list!: HTMLUListElement;
  const [active, setActive] = createSignal("");
  const current = () => {
    const chosen = active();
    return props.books.some((b) => b.id === chosen) ? chosen : props.books[0]?.id;
  };
  const tab = (id: string) => (current() === id ? 0 : -1);

  const items = () => [...list.children] as HTMLElement[];
  const focus = (at: number) => items()[at]?.querySelector<HTMLElement>("[data-open]")?.focus();
  const columns = () => {
    const all = items();
    return all.filter((li) => li.offsetTop === all[0]?.offsetTop).length || 1;
  };

  const menu = (book: Notebook): MenuItem[] => {
    const pinned = book.pinned ?? book.favorite;
    return [
      { label: "Open", icon: "notebook", onSelect: () => props.onOpen(book) },
      {
        label: "Add to conversation",
        icon: "agent",
        onSelect: () => void attachNotebookToConversation(book),
      },
      "separator",
      {
        label: pinned ? "Unpin" : "Pin to front",
        icon: "star",
        onSelect: () => void pinNotebook(book, !pinned),
      },
      {
        label: "Edit title and cover",
        icon: "edit",
        hint: "F2",
        onSelect: () => props.onEdit(book),
      },
      unseenItem(book),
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
      { label: "Export pages…", onSelect: () => props.onExport(book) },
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
        onSelect: () => props.onDelete(book, props.books.indexOf(book)),
      },
    ];
  };
  const openFor = (at: HTMLElement | MouseEvent, book: Notebook) =>
    openMenu(at, `Notebook: ${nameOf(book)}`, menu(book), "end");

  const key = (event: KeyboardEvent) => {
    // Shift+F10 and the Menu key arrive as a context menu event.
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const at = items().findIndex((li) => li.contains(event.target as Node));
    if (at < 0) return;
    const book = props.books.find((b) => b.id === items()[at]?.dataset.book);
    if (event.key === "F2" && book) props.onEdit(book);
    else if (event.key === "Delete" && book) {
      // A held key would take one book after another.
      if (!event.repeat) props.onDelete(book, at);
    } else {
      const to = step(event.key, at, items().length, columns());
      if (to === undefined) return;
      if (to !== null) focus(to);
    }
    event.preventDefault();
  };

  const More = (p: { book: Notebook }) => (
    <IconButton
      icon="more"
      label={`More for ${nameOf(p.book)}`}
      class="lib-more"
      tabIndex={tab(p.book.id)}
      aria-haspopup="menu"
      onClick={(e) => openFor(e.currentTarget, p.book)}
    />
  );

  return (
    <ul
      ref={list}
      class={props.view === "covers" ? "lib-grid" : "lib-list"}
      onKeyDown={key}
      onFocusIn={(e) => {
        const li = (e.target as HTMLElement).closest("li");
        if (li?.dataset.book) setActive(li.dataset.book);
      }}
    >
      <For each={props.books}>
        {(book) => (
          <li data-book={book.id} onContextMenu={(e) => openFor(e, book)}>
            <Show
              when={props.view === "covers"}
              fallback={
                <>
                  <button
                    type="button"
                    class="lib-row"
                    data-open
                    tabIndex={tab(book.id)}
                    aria-label={`${nameOf(book)}, ${count(book.pages)}, ${day(book.updatedAt)}`}
                    title={nameOf(book)}
                    onClick={() => props.onOpen(book)}
                  >
                    <MiniCover notebook={book} width={28} />
                    <strong>
                      {nameOf(book)}
                      <HiddenMark book={book} />
                    </strong>
                    <span>{count(book.pages)}</span>
                    <span class="lib-day">{day(book.updatedAt)}</span>
                  </button>
                  <More book={book} />
                </>
              }
            >
              <button
                type="button"
                class="lib-open"
                data-open
                tabIndex={tab(book.id)}
                aria-label={`${nameOf(book)}, ${count(book.pages)}`}
                title={nameOf(book)}
                onClick={() => props.onOpen(book)}
              >
                <NotebookCover book={book} />
              </button>
              <div class="lib-under">
                <span aria-hidden="true">{count(book.pages)}</span>
                <HiddenMark book={book} />
                <More book={book} />
              </div>
            </Show>
          </li>
        )}
      </For>
    </ul>
  );
}
