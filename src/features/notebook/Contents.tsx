import { createMemo, createSignal, For, Show } from "solid-js";
import type { Note, Notebook, PageCard } from "../../lib/contracts";
import { Icon, type MenuItem, openMenu } from "../../ui";
import { addContext, focusComposer, noteToAttachment, writeAttachmentDrag } from "../conversation";
import { showPanel } from "../shell/view";
import { isTemplate } from "./cards";
import { HiddenMark, MiniCover } from "./library";
import { ALL_PAGES, placePage, plainPages, templatePages, templatesIn } from "./linked";
import { pageMenu } from "./page-menu";
import { nameOf, pages } from "./pages";
import "./contents.css";

/** A page can be dragged into the conversation, or to another place in its notebook. */
export function dragPage(event: DragEvent, note: Note): void {
  writeAttachmentDrag(event, noteToAttachment(note));
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "copyMove";
}

/** What a new page can start from. Empty when it can only be blank. */
export function newPageMenu(book: Notebook, add: (from: PageCard | null) => void): MenuItem[] {
  const templates = templatesIn(book.id);
  if (!templates.length) return [];
  return [
    { label: "Blank page", onSelect: () => add(null) },
    { heading: "From a template" },
    ...templates.map((card) => ({ label: nameOf(card), onSelect: () => add(card) })),
  ];
}

/** The notebook's pages, beside the writing when there is room. */
export function Contents(props: {
  book: Notebook;
  current: string | null;
  backLabel?: string;
  hideBack?: boolean;
  onOpen: (id: string) => void;
  onNew: (from: PageCard | null) => void;
  onBack: () => void;
}) {
  let nav!: HTMLElement;
  /** The row with the keyboard. Tab comes in at the open page. */
  const [active, setActive] = createSignal<string | null>(null);
  const stop = createMemo(() => {
    const wanted = [active(), props.current].find((id) => id && pages.some((p) => p.id === id));
    return wanted ?? (plainPages()[0] ?? pages[0])?.id;
  });
  const rows = () => [...nav.querySelectorAll<HTMLElement>("li > .nb-row")];
  /** Arrow keys go through every row. With Alt they move the page, and the keyboard goes along. */
  const key = (event: KeyboardEvent & { currentTarget: HTMLElement }, note: Note, at: number) => {
    if (event.ctrlKey || event.shiftKey || event.metaKey) return;
    if (event.key === "a" && !event.altKey) {
      event.preventDefault();
      showPanel("agent");
      addContext(noteToAttachment(note));
      focusComposer();
      return;
    }
    const all = rows();
    const here = all.indexOf(event.currentTarget);
    const last = all.length - 1;
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    const to = by ? here + by : { Home: 0, End: last }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    if (!event.altKey) all[to]?.focus();
    else if (by) {
      const count = (isTemplate(note.id) ? templatePages() : plainPages()).length;
      if (at + by < 0 || at + by >= count) return;
      void placePage(note, at + by);
      queueMicrotask(() => rows()[to]?.focus());
    }
  };

  /** Pages that are listed together. A page is only dragged among them. */
  const Rows = (own: { label: string; pages: Note[] }) => {
    const [dragged, setDragged] = createSignal<string | null>(null);
    /** Where a dropped page would go: before this many others. */
    const [gap, setGap] = createSignal<number | null>(null);
    let list!: HTMLUListElement;
    const over = (event: DragEvent) => {
      if (!dragged()) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      const boxes = [...list.children].map((row) => row.getBoundingClientRect());
      const at = boxes.findIndex((box) => event.clientY < box.top + box.height / 2);
      setGap(at < 0 ? boxes.length : at);
    };
    const drop = (event: DragEvent) => {
      const to = gap();
      const from = own.pages.findIndex((p) => p.id === dragged());
      const note = own.pages[from];
      if (note && to !== null) {
        event.preventDefault();
        void placePage(note, to > from ? to - 1 : to);
      }
      end();
    };
    const end = () => {
      setDragged(null);
      setGap(null);
    };
    const mark = (at: number) => {
      if (gap() === at) return "before";
      return gap() === own.pages.length && at === own.pages.length - 1 ? "after" : undefined;
    };
    return (
      <ul
        ref={list}
        aria-label={own.label}
        onDragOver={over}
        onDrop={drop}
        onDragLeave={(e) => {
          if (!list.contains(e.relatedTarget as Node | null)) setGap(null);
        }}
      >
        <For each={own.pages}>
          {(note, at) => (
            <li data-gap={mark(at())}>
              <button
                type="button"
                class="nb-row"
                // One row takes Tab; arrow keys reach the others.
                tabIndex={stop() === note.id ? 0 : -1}
                aria-current={note.id === props.current ? "page" : undefined}
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown A"
                title={nameOf(note)}
                draggable={true}
                onDragStart={(event) => {
                  dragPage(event, note);
                  // Changing the row in this handler can cancel the drag.
                  setTimeout(() => setDragged(note.id));
                }}
                onDragEnd={end}
                onFocus={() => setActive(note.id)}
                onBlur={() => setActive(null)}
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
    );
  };

  const choice = () => templatesIn(props.book.id).length > 0;
  return (
    <nav ref={nav} class="nb-contents" aria-label="Pages">
      <Show when={!props.hideBack}>
        <button type="button" class="nb-back" onClick={() => props.onBack()}>
          <Icon name="back" />
          {props.backLabel ?? "Notebooks"}
        </button>
      </Show>
      <MiniCover notebook={props.book} width={56} />
      <h2>
        {nameOf(props.book)}
        <HiddenMark book={props.book} />
      </h2>
      <button
        type="button"
        class="nb-row nb-all"
        aria-current={props.current === ALL_PAGES ? "page" : undefined}
        onClick={() => props.onOpen(ALL_PAGES)}
      >
        All pages
      </button>
      <Rows label="Pages in order" pages={plainPages()} />
      <button
        type="button"
        class="nb-row nb-new"
        aria-haspopup={choice() ? "menu" : undefined}
        onClick={(event) => {
          const menu = newPageMenu(props.book, props.onNew);
          if (menu.length) openMenu(event.currentTarget, "New page", menu);
          else props.onNew(null);
        }}
      >
        <Icon name="plus" size={14} />
        New page
      </button>
      <Show when={templatePages().length > 0}>
        <h3 class="nb-group">Templates</h3>
        <Rows label="Templates" pages={templatePages()} />
      </Show>
    </nav>
  );
}
