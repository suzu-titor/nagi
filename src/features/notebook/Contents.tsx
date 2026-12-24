import { createSignal, For } from "solid-js";
import type { Note, Notebook } from "../../lib/contracts";
import { Icon, openMenu } from "../../ui";
import { noteToAttachment, writeAttachmentDrag } from "../conversation";
import { MiniCover } from "./library";
import { pageMenu } from "./page-menu";
import { movePage, nameOf, pages } from "./pages";

/** A page can be dragged into the conversation, or to another place in its notebook. */
export function dragPage(event: DragEvent, note: Note): void {
  writeAttachmentDrag(event, noteToAttachment(note));
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "copyMove";
}

/** The notebook's pages, beside the writing when there is room. */
export function Contents(props: {
  book: Notebook;
  current: string | null;
  onOpen: (id: string) => void;
  onNew: () => void;
  onBack: () => void;
}) {
  const [dragged, setDragged] = createSignal<string | null>(null);
  /** Where a dropped page would go: before this many others. */
  const [gap, setGap] = createSignal<number | null>(null);
  let list!: HTMLUListElement;

  const over = (event: DragEvent) => {
    if (!dragged()) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    const rows = [...list.children].map((row) => row.getBoundingClientRect());
    const at = rows.findIndex((box) => event.clientY < box.top + box.height / 2);
    setGap(at < 0 ? rows.length : at);
  };
  const drop = (event: DragEvent) => {
    const id = dragged();
    const to = gap();
    const from = pages.findIndex((p) => p.id === id);
    const note = pages[from];
    if (note && to !== null) {
      event.preventDefault();
      void movePage(note, props.book.id, to > from ? to - 1 : to);
    }
    end();
  };
  const end = () => {
    setDragged(null);
    setGap(null);
  };
  /** Alt and an arrow key move a page, and the keyboard goes with it. */
  const key = (event: KeyboardEvent, note: Note, at: number) => {
    const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    if (!event.altKey) {
      list.children[at + step]?.querySelector("button")?.focus();
      return;
    }
    const to = at + step;
    if (to < 0 || to >= pages.length) return;
    void movePage(note, props.book.id, to);
    queueMicrotask(() => list.children[to]?.querySelector("button")?.focus());
  };

  return (
    <nav class="nb-contents" aria-label="Pages">
      <button type="button" class="nb-back" onClick={() => props.onBack()}>
        <Icon name="back" />
        Notebooks
      </button>
      <MiniCover notebook={props.book} width={56} />
      <h2>{nameOf(props.book)}</h2>
      <ul
        ref={list}
        onDragOver={over}
        onDrop={drop}
        onDragLeave={(e) => {
          if (!list.contains(e.relatedTarget as Node | null)) setGap(null);
        }}
      >
        <For each={pages}>
          {(note, at) => (
            <li
              data-gap={
                gap() === at()
                  ? "before"
                  : gap() === pages.length && at() === pages.length - 1
                    ? "after"
                    : undefined
              }
            >
              <button
                type="button"
                class="nb-row"
                aria-current={note.id === props.current ? "page" : undefined}
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                title={nameOf(note)}
                draggable={true}
                onDragStart={(event) => {
                  dragPage(event, note);
                  // Changing the row in this handler can cancel the drag.
                  setTimeout(() => setDragged(note.id));
                }}
                onDragEnd={end}
                onKeyDown={(event) => key(event, note, at())}
                onContextMenu={(event) => openMenu(event, `Page: ${nameOf(note)}`, pageMenu(note))}
                onClick={() => props.onOpen(note.id)}
              >
                {nameOf(note)}
              </button>
            </li>
          )}
        </For>
      </ul>
      <button type="button" class="nb-row nb-new" onClick={() => props.onNew()}>
        <Icon name="plus" size={14} />
        New page
      </button>
    </nav>
  );
}
