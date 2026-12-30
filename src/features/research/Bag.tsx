import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { session, workspace } from "../../lib/app-state";
import type { Research, ResearchSource } from "../../lib/commands/research";
import type { Note, Notebook } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { Button, Icon, IconButton, type MenuItem, openMenu, Segmented } from "../../ui";
import { writeNotebookDrag, writeSourceDrag } from "../conversation";
import { handoffs } from "../handoff/state";
import { saying } from "../handoff/words";
import {
  bookMenu,
  HiddenMark,
  MiniCover,
  NotebookCover,
  PageOut,
  previewOf,
  setDeletingBook,
  setEditingBook,
} from "../notebook/library";
import { ago, count } from "../notebook/library/dates";
import { matchingLine } from "../notebook/library/match";
import { linesOf } from "../notebook/library/previews";
import { importFolder, openToday } from "../notebook/linked";
import {
  attachNotebookToConversation,
  deleteNotebook,
  exportPages,
  loadedProject,
  loadNotebooks,
  nameOf,
  notebooks,
  openPage,
  pinNotebook,
  reorderNotebooks,
} from "../notebook/pages";
import { showPanel, uncoverPage } from "../shell/view";
import { askAcross } from "./ask";
import { many, openLive } from "./collect";
import { bagChosen, openResearch } from "./place";
import { focusQuestion, QuestionBox } from "./QuestionBox";
import { question, useQuestion } from "./question";
import { openNotebook } from "./Recent";
import { all, attempt, saved } from "./state";
import "./bag.css";

type BagView = "bag" | "list" | "sources";
const VIEW_KEY = "nagi.bag.view";
const BAG_DRAG = "application/x-nagi-bag-order";
const SEARCH_DELAY = 140;
/** As many saved sources as the native side sends for the whole project. */
const NEWEST_SOURCES = 60;

function savedView(): BagView {
  try {
    return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "bag";
  } catch {
    return "bag";
  }
}
function keepView(v: BagView): void {
  if (v === "sources") return;
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {
    // Harmless when storage is unavailable.
  }
}

const isPinned = (b: Notebook) => Boolean(b.pinned ?? b.favorite);

/** Plain counts for a notebook: pages and sources. */
function bookCounts(book: Notebook): string {
  const parts: string[] = [];
  if (book.pages > 0) parts.push(count(book.pages));
  const srcCount =
    book.sources ??
    all.filter((r) => r.notebookId === book.id).reduce((sum, r) => sum + r.sources, 0);
  if (srcCount > 0) parts.push(many(srcCount, "source"));
  if (parts.length === 0) return "Blank";
  return parts.join(", ");
}

/** First meaningful plain line of what was last written in a notebook. */
function lastWrittenLine(book: Notebook): string {
  const prev = previewOf(book.id);
  if (!prev) return "";
  const title = prev.title.trim();
  const firstLine = linesOf(prev.text)[0]?.text?.trim() ?? "";
  if (title && firstLine && !firstLine.toLowerCase().startsWith(title.toLowerCase())) {
    return `${title} — ${firstLine}`.replace(" — ", ": ");
  }
  return title || firstLine;
}

function openBeside(id: string): void {
  if (session.openNotebookId !== id) openPage(id, previewOf(id)?.noteId ?? null);
  uncoverPage();
  showPanel("notebook");
}

function importMenu(workspaceId: string, onDone: () => void) {
  return [
    {
      label: "Obsidian vault…",
      icon: "folder" as const,
      onSelect: () => void importFolder(workspaceId, "obsidian").then((ok) => ok && onDone()),
    },
    {
      label: "Notion export…",
      icon: "folder" as const,
      onSelect: () => void importFolder(workspaceId, "notion").then((ok) => ok && onDone()),
    },
    "separator" as const,
    {
      label: "Folder of Markdown…",
      icon: "file" as const,
      onSelect: () => void importFolder(workspaceId, "markdown").then((ok) => ok && onDone()),
    },
  ];
}

/**
 * The project's Bag: every notebook in the project, arranged like real notebooks
 * you can pick up, pin, reorder, search across, archive, import into, or move to
 * another project.
 */
export function Bag(props: { onReload?: () => void }) {
  const wsId = () => workspace()?.id ?? "";
  // Restore any unsent question for this project even when the box starts collapsed.
  useQuestion();
  const [view, setView] = createSignal<BagView>(savedView());
  const [query, setQuery] = createSignal("");
  const [settled, setSettled] = createSignal("");
  const [asking, setAsking] = createSignal(false);
  const [showArchive, setShowArchive] = createSignal(false);
  const [draggedId, setDraggedId] = createSignal<string | null>(null);
  const [dropId, setDropId] = createSignal<string | null>(null);
  const [announced, setAnnounced] = createSignal("");
  let searchInput: HTMLInputElement | undefined;
  let bagEl!: HTMLDivElement;

  const active = createMemo(() => notebooks.filter((b) => !b.archived));
  const pinned = createMemo(() => active().filter(isPinned));
  const rest = createMemo(() => active().filter((b) => !isPinned(b)));
  const archived = createMemo(() => notebooks.filter((b) => b.archived));

  const showQuestion = () => asking() || question.text.trim() !== "" || question.chosen.length > 0;

  // Wait for this project's notebooks to load fresh before auto-entering a single notebook.
  const [freshProject, setFreshProject] = createSignal<string | null>(null);
  createEffect(
    on(wsId, (id) => {
      setFreshProject(null);
      if (!id) return;
      void loadNotebooks(id)
        .then(() => {
          if (wsId() === id) setFreshProject(id);
        })
        .catch(() => {});
    }),
  );

  // With one notebook, go straight into it unless the person stepped back to the Bag.
  createEffect(() => {
    const id = wsId();
    if (!id || freshProject() !== id || loadedProject() !== id) return;
    if (session.layout !== "research") return;
    if (session.research.id !== null || session.openNotebookId !== null || session.notebookFull) {
      return;
    }
    if (bagChosen() === id) return;
    if (question.text.trim() !== "" || question.chosen.length > 0) return;
    const list = active();
    if (list.length === 1 && list[0]) {
      openNotebook(list[0].id);
    }
  });

  // Debounce search across bag contents.
  createEffect(
    on(query, (now) => {
      const t = setTimeout(() => setSettled(now.trim()), now.trim() ? SEARCH_DELAY : 0);
      onCleanup(() => clearTimeout(t));
    }),
  );

  // Reset search when switching projects.
  createEffect(
    on(wsId, () => {
      setQuery("");
      setSettled("");
      setAsking(false);
    }),
  );

  const [foundPages] = createResource(
    () => (settled() && wsId() ? { workspaceId: wsId(), query: settled() } : null),
    ({ workspaceId, query: q }) => call("note_search", { workspaceId, notebookId: null, query: q }),
  );

  const matchedBooks = createMemo(() => {
    const q = settled().toLowerCase();
    if (!q) return [];
    return notebooks.filter((b) => nameOf(b).toLowerCase().includes(q));
  });

  const matchedResearch = createMemo<Research[]>(() => {
    const q = settled().toLowerCase();
    if (!q) return [];
    return all.filter(
      (r) => r.title.toLowerCase().includes(q) || r.question.toLowerCase().includes(q),
    );
  });

  const matchedSources = createMemo<ResearchSource[]>(() => {
    const q = settled().toLowerCase();
    if (!q) return [];
    return saved.filter((s) =>
      [s.title, s.url ?? "", s.path ?? "", ...s.tags].join(" ").toLowerCase().includes(q),
    );
  });

  const activeWork = createMemo(() =>
    handoffs.filter(
      (h) => h.kind === "research" && h.workspaceId === wsId() && h.state === "working",
    ),
  );

  const chooseView = (next: BagView) => {
    setView(next);
    keepView(next);
  };

  /** Reorders notebooks within the same group (pinned or unpinned) and persists full bag order. */
  const moveBook = (book: Notebook, toIndex: number) => {
    const group = isPinned(book) ? [...pinned()] : [...rest()];
    const from = group.findIndex((b) => b.id === book.id);
    if (from < 0 || toIndex < 0 || toIndex >= group.length || from === toIndex) return;
    group.splice(from, 1);
    group.splice(toIndex, 0, book);
    const nextIds = isPinned(book)
      ? [...group.map((b) => b.id), ...rest().map((b) => b.id)]
      : [...pinned().map((b) => b.id), ...group.map((b) => b.id)];
    void reorderNotebooks(wsId(), nextIds);
    setAnnounced(`Moved ${nameOf(book)} ${toIndex < from ? "earlier" : "later"} in the bag.`);
  };

  const stepBook = (book: Notebook, by: number) => {
    const group = isPinned(book) ? pinned() : rest();
    const at = group.findIndex((b) => b.id === book.id);
    if (at < 0) return;
    moveBook(book, at + by);
    setTimeout(() => {
      bagEl
        ?.querySelector<HTMLElement>(`[data-notebook="${CSS.escape(book.id)}"] [data-bag-open]`)
        ?.focus();
    }, 30);
  };

  const menuFor = (book: Notebook) => {
    const group = isPinned(book) ? pinned() : rest();
    const at = group.findIndex((b) => b.id === book.id);
    return bookMenu(
      { ...book },
      () => openNotebook(book.id),
      () => openBeside(book.id),
      book.archived
        ? undefined
        : {
            onMoveEarlier: at > 0 ? () => stepBook(book, -1) : undefined,
            onMoveLater: at >= 0 && at < group.length - 1 ? () => stepBook(book, 1) : undefined,
          },
    );
  };

  const onBookKey = (e: KeyboardEvent, book: Notebook) => {
    if (e.metaKey) return;
    if (e.altKey && !e.ctrlKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      stepBook(book, e.key === "ArrowUp" ? -1 : 1);
      return;
    }
    if (e.ctrlKey && e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      stepBook(book, e.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    if (e.ctrlKey || e.altKey) return;
    if (e.key === "F2") {
      e.preventDefault();
      setEditingBook(book);
    } else if (e.key === "p" || e.key === "P") {
      e.preventDefault();
      void pinNotebook(book);
    } else if (e.key === "a" || e.key === "A") {
      e.preventDefault();
      void attachNotebookToConversation(book);
    } else if (e.key === "Delete" && !e.repeat) {
      e.preventDefault();
      if (book.pages > 0) setDeletingBook(book);
      else void deleteNotebook(book);
    } else if (
      e.key === "ArrowLeft" ||
      e.key === "ArrowRight" ||
      e.key === "ArrowUp" ||
      e.key === "ArrowDown" ||
      e.key === "Home" ||
      e.key === "End"
    ) {
      const buttons = [...bagEl.querySelectorAll<HTMLElement>("[data-bag-open]")];
      const here = buttons.indexOf(e.currentTarget as HTMLElement);
      if (here < 0) return;
      let next = here;
      if (e.key === "ArrowRight" || e.key === "ArrowDown")
        next = Math.min(buttons.length - 1, here + 1);
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = Math.max(0, here - 1);
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = buttons.length - 1;
      if (next !== here) {
        e.preventDefault();
        buttons[next]?.focus();
      }
    }
  };

  const onDragStart = (e: DragEvent, book: Notebook) => {
    e.dataTransfer?.setData(BAG_DRAG, book.id);
    writeNotebookDrag(e, book);
    setDraggedId(book.id);
  };
  const onDragOver = (e: DragEvent, target: Notebook) => {
    if (!e.dataTransfer?.types.includes(BAG_DRAG)) return;
    const fromId = draggedId();
    if (!fromId || fromId === target.id) return;
    const fromBook = notebooks.find((b) => b.id === fromId);
    if (
      !fromBook ||
      isPinned(fromBook) !== isPinned(target) ||
      fromBook.archived ||
      target.archived
    ) {
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    setDropId(target.id);
  };
  const onDrop = (e: DragEvent, target: Notebook) => {
    const fromId = e.dataTransfer?.getData(BAG_DRAG) || draggedId();
    setDraggedId(null);
    setDropId(null);
    if (!fromId || fromId === target.id) return;
    const fromBook = notebooks.find((b) => b.id === fromId);
    if (!fromBook || isPinned(fromBook) !== isPinned(target)) return;
    e.preventDefault();
    const group = isPinned(target) ? pinned() : rest();
    const toIdx = group.findIndex((b) => b.id === target.id);
    if (toIdx >= 0) moveBook(fromBook, toIdx);
  };
  const onDragEnd = () => {
    setDraggedId(null);
    setDropId(null);
  };

  const moreBag = (at: HTMLElement) =>
    openMenu(
      at,
      "More for this bag",
      [
        { label: "Today's page", icon: "note", onSelect: () => void openToday() },
        "separator",
        ...importMenu(wsId(), () => props.onReload?.()),
        "separator",
        {
          label: "Export all notebooks…",
          icon: "download",
          onSelect: () => void exportPages(wsId(), null),
        },
      ],
      "end",
    );

  const BookCard = (p: { book: Notebook; featured?: boolean }) => {
    const b = () => p.book;
    const preview = () => previewOf(b().id);
    const written = () => lastWrittenLine(b());
    const pinnedFlag = () => isPinned(b());
    const hasContent = () => Boolean(preview() || b().pages > 0);
    return (
      <li
        class="bag-item"
        data-notebook={b().id}
        data-featured={p.featured ? "" : undefined}
        data-drop={dropId() === b().id ? "" : undefined}
        data-dragging={draggedId() === b().id ? "" : undefined}
        onDragOver={(e) => onDragOver(e, b())}
        onDragLeave={() => dropId() === b().id && setDropId(null)}
        onDrop={(e) => onDrop(e, b())}
      >
        <button
          type="button"
          class="bag-book"
          data-bag-open=""
          draggable={!b().archived}
          aria-keyshortcuts="Enter F2 P A Delete Alt+ArrowUp Alt+ArrowDown Control+Shift+ArrowLeft Control+Shift+ArrowRight"
          onDragStart={(e) => onDragStart(e, b())}
          onDragEnd={onDragEnd}
          onKeyDown={(e) => onBookKey(e, b())}
          onClick={() => openNotebook(b().id)}
          onContextMenu={(e) => openMenu(e, nameOf(b()), menuFor(b()))}
        >
          <span class="bag-art" data-blank={hasContent() ? undefined : ""} aria-hidden="true">
            <Show when={hasContent()} fallback={<NotebookCover book={b()} />}>
              <PageOut book={b()} preview={preview()} />
            </Show>
          </span>
          <span class="bag-meta">
            <strong class="bag-title">
              <Show when={pinnedFlag()}>
                <span class="bag-pin" aria-hidden="true">
                  <Icon name="star" size={12} />
                </span>
              </Show>
              <span>{nameOf(b())}</span>
              <HiddenMark book={b()} />
            </strong>
            <Show when={written()}>{(line) => <span class="bag-excerpt">{line()}</span>}</Show>
            <small class="bag-counts">
              {bookCounts(b())}, {ago(b().updatedAt)}
            </small>
          </span>
        </button>
        <IconButton
          icon="more"
          size={14}
          class="bag-more"
          label={`More for ${nameOf(b())}`}
          aria-haspopup="menu"
          onClick={(e) => openMenu(e.currentTarget, nameOf(b()), menuFor(b()), "end")}
        />
      </li>
    );
  };

  const BookRow = (p: { book: Notebook }) => {
    const b = () => p.book;
    const written = () => lastWrittenLine(b());
    const pinnedFlag = () => isPinned(b());
    return (
      <li
        class="bag-row-item"
        data-notebook={b().id}
        data-drop={dropId() === b().id ? "" : undefined}
        data-dragging={draggedId() === b().id ? "" : undefined}
        onDragOver={(e) => onDragOver(e, b())}
        onDragLeave={() => dropId() === b().id && setDropId(null)}
        onDrop={(e) => onDrop(e, b())}
      >
        <button
          type="button"
          class="bag-row"
          data-bag-open=""
          draggable={!b().archived}
          aria-keyshortcuts="Enter F2 P A Delete Alt+ArrowUp Alt+ArrowDown"
          onDragStart={(e) => onDragStart(e, b())}
          onDragEnd={onDragEnd}
          onKeyDown={(e) => onBookKey(e, b())}
          onClick={() => openNotebook(b().id)}
          onContextMenu={(e) => openMenu(e, nameOf(b()), menuFor(b()))}
        >
          <MiniCover notebook={b()} width={26} />
          <span class="bag-row-main">
            <strong>
              <Show when={pinnedFlag()}>
                <span class="bag-pin" aria-hidden="true">
                  <Icon name="star" size={12} />
                </span>
              </Show>
              <span>{nameOf(b())}</span>
              <HiddenMark book={b()} />
            </strong>
            <Show when={written()}>{(line) => <span class="bag-row-excerpt">{line()}</span>}</Show>
          </span>
          <span class="bag-row-counts">{bookCounts(b())}</span>
          <span class="bag-row-ago">{ago(b().updatedAt)}</span>
        </button>
        <IconButton
          icon="more"
          size={14}
          class="bag-more"
          label={`More for ${nameOf(b())}`}
          aria-haspopup="menu"
          onClick={(e) => openMenu(e.currentTarget, nameOf(b()), menuFor(b()), "end")}
        />
      </li>
    );
  };

  const openFoundPage = (note: Note) => {
    openPage(note.notebookId, note.id);
    openNotebook(note.notebookId);
  };

  const pageMatches = () => (foundPages.error ? [] : (foundPages() ?? []));
  const totalSearchHits = () =>
    matchedBooks().length +
    pageMatches().length +
    matchedResearch().length +
    matchedSources().length;

  return (
    <div ref={bagEl} class="bag">
      <Show when={activeWork().length > 0}>
        <div class="bag-working" role="status">
          <For each={activeWork()}>
            {(h) => (
              <button
                type="button"
                class="bag-working-row"
                onClick={() => h.researchId && void openResearch(h.researchId)}
              >
                <Icon name="research" size={14} />
                <span>
                  <strong>{h.detail.title}</strong> {saying(h)}
                </span>
                <small>Open</small>
              </button>
            )}
          </For>
        </div>
      </Show>

      <Show
        when={active().length > 0}
        fallback={
          <div class="bag-empty">
            <div class="bag-invite">
              <div class="bag-blank-art" aria-hidden="true">
                <PageOut blank={{ color: "sand", symbol: "book" }} />
              </div>
              <div class="bag-invite-text">
                <h1>Start your first notebook</h1>
                <p>
                  This project's bag holds your notebooks, their pages, saved sources and research.
                </p>
                <div class="bag-invite-actions">
                  <Button kind="primary" icon="plus" onClick={() => setEditingBook("new")}>
                    New notebook
                  </Button>
                  <Button
                    icon="folder"
                    aria-haspopup="menu"
                    onClick={(e) =>
                      openMenu(
                        e.currentTarget,
                        "Import into this bag",
                        importMenu(wsId(), () => props.onReload?.()),
                      )
                    }
                  >
                    Import from Obsidian or Notion
                  </Button>
                </div>
              </div>
            </div>

            <div class="bag-ask-empty">
              <h2>What do you want to find out?</h2>
              <QuestionBox />
            </div>
          </div>
        }
      >
        <header class="bag-head">
          <div class="bag-heading">
            <h1>Bag</h1>
            <span class="bag-total">{many(active().length, "notebook")}</span>
          </div>
          <div class="bag-actions">
            <Button
              kind={showQuestion() ? "plain" : "quiet"}
              icon="research"
              aria-expanded={showQuestion()}
              onClick={() => {
                const next = !showQuestion();
                setAsking(next);
                if (next) focusQuestion();
              }}
            >
              Ask
            </Button>
            <Button
              kind="quiet"
              icon="folder"
              aria-haspopup="menu"
              onClick={(e) =>
                openMenu(
                  e.currentTarget,
                  "Import into this bag",
                  importMenu(wsId(), () => props.onReload?.()),
                )
              }
            >
              Import
            </Button>
            <Button kind="primary" icon="plus" onClick={() => setEditingBook("new")}>
              <span>
                New<span class="bag-wide"> notebook</span>
              </span>
            </Button>
            <IconButton
              icon="more"
              label="More for this bag"
              aria-haspopup="menu"
              onClick={(e) => moreBag(e.currentTarget)}
            />
          </div>
        </header>

        <Show when={showQuestion()}>
          <section class="bag-ask" aria-label="Start a research">
            <QuestionBox />
          </section>
        </Show>

        <div class="bag-bar">
          <label class="lib-search bag-search">
            <Icon name="search" size={14} />
            <input
              ref={searchInput}
              type="text"
              aria-label="Search notebooks, pages and sources"
              placeholder="Search notebooks, pages and sources"
              autocomplete="off"
              spellcheck={false}
              maxLength={200}
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query()) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery("");
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  bagEl.querySelector<HTMLElement>("[data-bag-open], .bag-hit")?.focus();
                }
              }}
            />
            <Show when={query()}>
              <IconButton
                icon="close"
                size={12}
                label="Clear search"
                onClick={() => {
                  setQuery("");
                  searchInput?.focus();
                }}
              />
            </Show>
          </label>
          <Show when={!settled()}>
            <Segmented
              look="text"
              label="Show the bag as"
              value={view()}
              options={[
                { value: "bag", label: "Notebooks" },
                { value: "list", label: "List" },
                { value: "sources", label: "Sources" },
              ]}
              onChange={chooseView}
            />
          </Show>
        </div>

        <Show
          when={!settled()}
          fallback={
            <section class="bag-results" aria-label="Search results">
              <Show
                when={totalSearchHits() > 0 || foundPages.loading}
                fallback={
                  <p class="rs-hint">No notebooks, pages or sources match “{settled()}”.</p>
                }
              >
                <Show when={matchedBooks().length > 0}>
                  <div class="bag-res-group">
                    <h2>Notebooks</h2>
                    <ul class="bag-list">
                      <For each={matchedBooks()}>{(book) => <BookRow book={book} />}</For>
                    </ul>
                  </div>
                </Show>

                <Show when={pageMatches().length > 0}>
                  <div class="bag-res-group">
                    <h2>Pages</h2>
                    <ul class="bag-hits">
                      <For each={pageMatches()}>
                        {(note) => {
                          const book = notebooks.find((b) => b.id === note.notebookId);
                          const line = matchingLine(note.body, settled());
                          return (
                            <li>
                              <button
                                type="button"
                                class="bag-hit"
                                onClick={() => openFoundPage(note)}
                              >
                                <span class="bag-hit-main">
                                  <strong>{nameOf(note)}</strong>
                                  <Show when={line.before || line.match || line.after}>
                                    <span class="bag-hit-line">
                                      {line.before}
                                      <Show when={line.match}>
                                        <mark>{line.match}</mark>
                                      </Show>
                                      {line.after}
                                    </span>
                                  </Show>
                                </span>
                                <Show when={book}>
                                  {(b) => (
                                    <span class="bag-hit-from">
                                      <MiniCover notebook={b()} width={16} />
                                      <span>{nameOf(b())}</span>
                                    </span>
                                  )}
                                </Show>
                              </button>
                            </li>
                          );
                        }}
                      </For>
                    </ul>
                  </div>
                </Show>

                <Show when={matchedResearch().length > 0 || matchedSources().length > 0}>
                  <div class="bag-res-group">
                    <h2>Research and sources</h2>
                    <ul class="bag-hits">
                      <For each={matchedResearch()}>
                        {(r) => (
                          <li>
                            <button
                              type="button"
                              class="bag-hit"
                              onClick={() => void openResearch(r.id)}
                            >
                              <span class="bag-hit-main">
                                <strong>{r.title}</strong>
                                <Show when={r.question && r.question !== r.title}>
                                  <span class="bag-hit-line">{r.question}</span>
                                </Show>
                              </span>
                              <span class="bag-hit-from">
                                <Icon name="research" size={14} />
                                <span>Research</span>
                              </span>
                            </button>
                          </li>
                        )}
                      </For>
                      <For each={matchedSources()}>
                        {(s) => (
                          <li>
                            <button
                              type="button"
                              class="bag-hit"
                              onClick={() =>
                                void openResearch(s.researchId, { view: "reader", sourceId: s.id })
                              }
                            >
                              <span class="bag-hit-main">
                                <strong>{s.title}</strong>
                                <Show when={s.url ?? s.path}>
                                  {(loc) => <span class="bag-hit-line">{loc()}</span>}
                                </Show>
                              </span>
                              <span class="bag-hit-from">
                                <Icon name={s.url ? "browse" : "file"} size={14} />
                                <span>
                                  {all.find((r) => r.id === s.researchId)?.title ?? "Source"}
                                </span>
                              </span>
                            </button>
                          </li>
                        )}
                      </For>
                    </ul>
                  </div>
                </Show>
              </Show>
            </section>
          }
        >
          <section
            class="bag-well"
            aria-label={view() === "sources" ? "Sources in this bag" : "Notebooks in this bag"}
          >
            <Show
              when={view() !== "sources"}
              fallback={
                <section class="bag-section" aria-label="All sources">
                  <Show
                    when={saved.length > 0}
                    fallback={
                      <p class="rs-hint">
                        Pages, files and notes that you add to a research are kept here.
                      </p>
                    }
                  >
                    <ul class="bag-hits">
                      <For each={saved}>
                        {(s) => {
                          const from = () => all.find((r) => r.id === s.researchId);
                          const book = () => {
                            const id = from()?.notebookId;
                            return id ? notebooks.find((b) => b.id === id) : undefined;
                          };
                          const menu = (): MenuItem[] => [
                            {
                              label: "Open",
                              icon: s.url ? "browse" : s.path ? "file" : "notebook",
                              onSelect: () =>
                                void openResearch(s.researchId, { view: "reader", sourceId: s.id }),
                            },
                            {
                              label: "Add to conversation",
                              icon: "agent",
                              hint: "A",
                              disabled: !s.characters,
                              onSelect: () => void askAcross([s]),
                            },
                            ...(s.url
                              ? [
                                  {
                                    label: "Open the live page",
                                    icon: "browse" as const,
                                    onSelect: () =>
                                      void attempt("The page could not be opened.", () =>
                                        openLive(s.url ?? ""),
                                      ),
                                  },
                                ]
                              : []),
                          ];
                          return (
                            <li class="bag-row-item">
                              <button
                                type="button"
                                class="bag-hit"
                                draggable={s.characters > 0}
                                aria-keyshortcuts={s.characters > 0 ? "Enter A" : "Enter"}
                                onDragStart={(e) => {
                                  const id = wsId();
                                  if (id && s.characters > 0) {
                                    writeSourceDrag(e, {
                                      workspaceId: id,
                                      sourceId: s.id,
                                      title: s.title,
                                    });
                                  }
                                }}
                                onKeyDown={(e) => {
                                  if (
                                    (e.key === "a" || e.key === "A") &&
                                    !e.ctrlKey &&
                                    !e.altKey &&
                                    !e.metaKey &&
                                    s.characters > 0
                                  ) {
                                    e.preventDefault();
                                    void askAcross([s]);
                                  }
                                }}
                                onClick={() =>
                                  void openResearch(s.researchId, {
                                    view: "reader",
                                    sourceId: s.id,
                                  })
                                }
                                onContextMenu={(e) => openMenu(e, s.title, menu())}
                              >
                                <span class="bag-hit-main">
                                  <strong>{s.title}</strong>
                                  <Show when={s.url ?? s.path}>
                                    {(loc) => <span class="bag-hit-line">{loc()}</span>}
                                  </Show>
                                </span>
                                <span class="bag-hit-from">
                                  <Show
                                    when={book()}
                                    fallback={
                                      <Icon
                                        name={s.url ? "browse" : s.path ? "file" : "notebook"}
                                        size={14}
                                      />
                                    }
                                  >
                                    {(b) => <MiniCover notebook={b()} width={16} />}
                                  </Show>
                                  <span>{from()?.title ?? "Source"}</span>
                                </span>
                              </button>
                              <IconButton
                                icon="more"
                                size={14}
                                class="bag-more"
                                label={`More for ${s.title}`}
                                aria-haspopup="menu"
                                onClick={(e) => openMenu(e.currentTarget, s.title, menu(), "end")}
                              />
                            </li>
                          );
                        }}
                      </For>
                    </ul>
                    <Show when={saved.length >= NEWEST_SOURCES}>
                      <p class="rs-hint">
                        Showing the {NEWEST_SOURCES} newest sources. Older ones are in their
                        notebook.
                      </p>
                    </Show>
                  </Show>
                </section>
              }
            >
              <Show when={pinned().length > 0}>
                <section class="bag-section" aria-label="Pinned notebooks">
                  <h2 class="bag-section-title">Pinned</h2>
                  <Show
                    when={view() === "bag"}
                    fallback={
                      <ul class="bag-list">
                        <For each={pinned()}>{(book) => <BookRow book={book} />}</For>
                      </ul>
                    }
                  >
                    <ul class="bag-books bag-books-pinned">
                      <For each={pinned()}>{(book) => <BookCard book={book} featured />}</For>
                    </ul>
                  </Show>
                </section>
              </Show>

              <Show when={rest().length > 0}>
                <section class="bag-section" aria-label="All notebooks">
                  <Show when={pinned().length > 0}>
                    <h2 class="bag-section-title">In the bag</h2>
                  </Show>
                  <Show
                    when={view() === "bag"}
                    fallback={
                      <ul class="bag-list">
                        <For each={rest()}>{(book) => <BookRow book={book} />}</For>
                      </ul>
                    }
                  >
                    <ul class="bag-books">
                      <For each={rest()}>{(book) => <BookCard book={book} />}</For>
                    </ul>
                  </Show>
                </section>
              </Show>
            </Show>
          </section>
        </Show>
      </Show>

      <Show when={archived().length > 0 && !settled()}>
        <section class="bag-archive" aria-label="Archived notebooks">
          <h2>
            <button
              type="button"
              class="rs-fold"
              aria-expanded={showArchive()}
              onClick={() => setShowArchive((v) => !v)}
            >
              <Icon name={showArchive() ? "down" : "right"} size={12} />
              Archive ({archived().length})
            </button>
          </h2>
          <Show when={showArchive()}>
            <ul class="bag-list">
              <For each={archived()}>{(book) => <BookRow book={book} />}</For>
            </ul>
          </Show>
        </section>
      </Show>

      <p class="ui-hidden" role="status">
        {announced()}
      </p>
    </div>
  );
}
