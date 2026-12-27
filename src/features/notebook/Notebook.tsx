import { createComputed, createEffect, createSignal, on, Show, untrack } from "solid-js";
import { session } from "../../lib/app-state";
import { AppError } from "../../lib/ipc";
import { Button, IconButton, leave, play, useSwapIn } from "../../ui";
import { NOTES, openNote, stickies, Wall } from "../sticky";
import { loadStickies } from "../sticky/state";
import { cardsProject, isTemplate, loadCards } from "./cards";
import { editorLink } from "./editor-link";
import { Library } from "./library";
import { ALL_PAGES } from "./linked";
import { PageView } from "./PageView";
import {
  clearPages,
  leaveProject,
  loadedNotebook,
  loadedProject,
  loadNotebooks,
  loadPages,
  notebooks,
  openPage,
  pages,
} from "./pages";
import "./notebook.css";

/** The notebook: the library, or one page of an open notebook. */
export function Notebook(props: {
  workspaceId: string;
  /** Covers the page instead of sitting beside it. */
  full: boolean;
  onFull: (full: boolean) => void;
  /** Hides the notebook, where there is something behind it. */
  onClose?: () => void;
  onOpenUrl: (url: string) => void;
  /** Goes to Build, where an unsent request is ready. */
  onBuild: () => void;
}) {
  const [error, setError] = createSignal<string | null>(null);
  let root!: HTMLElement;
  const book = () => notebooks.find((b) => b.id === session.openNotebookId);

  const loadBooks = async () => {
    try {
      await loadNotebooks(props.workspaceId);
      setError(null);
    } catch (cause) {
      setError(cause instanceof AppError ? cause.message : "Your notebooks could not be loaded.");
    }
  };
  const loadBook = async (workspaceId: string, notebookId: string) => {
    if (untrack(loadedNotebook) !== notebookId) clearPages();
    const current = () =>
      props.workspaceId === workspaceId && session.openNotebookId === notebookId;
    try {
      await loadPages(workspaceId, notebookId);
      // Until then nobody knows which of them are templates.
      if (!session.openNoteId && cardsProject() !== workspaceId) await loadCards(workspaceId);
      if (!current() || loadedNotebook() !== notebookId) return;
      setError(null);
      const { openNoteId } = session;
      if (openNoteId !== ALL_PAGES && !pages.some((p) => p.id === openNoteId)) {
        openPage(notebookId, pages.find((p) => !isTemplate(p.id))?.id ?? pages[0]?.id ?? null);
      }
    } catch (cause) {
      if (!current()) return;
      // It was deleted, so the library is the place to be.
      if (cause instanceof AppError && cause.code === "not_found") openPage(null, null);
      else setError(cause instanceof AppError ? cause.message : "The pages could not be loaded.");
    }
  };

  // Found by a search or a link, a sticky note is shown where it belongs, which is no notebook.
  createEffect(() => {
    const { openNotebookId: id, openNoteId: noteId } = session;
    if (!id || loadedProject() !== props.workspaceId || book()) return;
    void loadStickies().then(() => {
      if (session.openNotebookId !== id || !stickies.some((s) => s.notebookId === id)) return;
      openPage(null, NOTES);
      if (noteId && stickies.some((s) => s.id === noteId)) void openNote({ id: noteId });
    });
  });

  /** The chosen book lifts off the shelf and swings open while its page comes up. */
  const openBook = (id: string) => {
    const book = root?.querySelector<HTMLElement>(`[data-book="${CSS.escape(id)}"] .book`);
    if (!book) return;
    const from = book.getBoundingClientRect();
    const pane = root.getBoundingClientRect();
    const dx = pane.left + pane.width * 0.3 - (from.left + from.width / 2);
    const dy = pane.top + pane.height * 0.4 - (from.top + from.height / 2);
    const swung = (part: number, turn: number) =>
      `perspective(1200px) translate(${dx * part}px, ${dy * part}px) scale(${1 + part / 2}) rotateY(${turn}deg)`;
    leave(
      book,
      [
        { opacity: 1, transform: swung(0.8, -25), offset: 0.55 },
        { opacity: 0, transform: swung(1, -85) },
      ],
      { time: "--t-book", origin: "0 50%" },
    );
  };
  // Before the shelf is taken down, while the book can still be seen.
  createComputed(
    on(
      () => session.openNotebookId,
      (id, before) => {
        if (id && !before) openBook(id);
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      () => session.openNotebookId,
      (id, before) => {
        // Behind something else nobody sees it, and it must be whole when it is brought forward.
        if (!!id === !!before || !root.getClientRects().length) return;
        const next = root.querySelector(id ? ".nb-open" : ".nb-library");
        const from = id ? { opacity: 0, translate: "0 10px" } : { opacity: 0, scale: "1.02" };
        const to = { opacity: 1, translate: "0 0", scale: "1" };
        // The page lets the cover have the first moment. It can be used all the while.
        const frames = id ? [from, { ...from, offset: 0.25 }, to] : [from, to];
        if (next) play(next, frames, "--t-book");
      },
      { defer: true },
    ),
  );
  useSwapIn(
    () => root.querySelector(".nb-page"),
    () => session.openNoteId,
    [{ opacity: 0.2 }, { opacity: 1 }],
  );

  createEffect(
    on(
      () => props.workspaceId,
      (id) => {
        if (leaveProject(id)) editorLink()?.clear();
        void loadBooks();
      },
    ),
  );
  createEffect(
    on([() => props.workspaceId, () => session.openNotebookId], ([workspaceId, id]) => {
      if (id) void loadBook(workspaceId, id);
      else clearPages();
    }),
  );
  // What was chosen is gone from the screen now, so Tab goes on from the notebook and not the window.
  createEffect(
    on(
      [() => session.openNotebookId, () => session.openNoteId],
      () =>
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) {
            const current = root.querySelector<HTMLElement>('.nb-row[aria-current="page"]');
            const target = current && current.offsetParent !== null ? current : root;
            target.focus({ preventScroll: true });
          }
        }),
      { defer: true },
    ),
  );

  return (
    <section ref={root} class="notebook" aria-label="Notebook" tabIndex={-1}>
      <Show when={error() && loadedProject() !== props.workspaceId}>
        <header class="nb-head">
          <span class="nb-where">Notebooks</span>
          <Show when={props.onClose}>
            {(close) => (
              <IconButton
                icon="close"
                size={14}
                label="Hide notebook"
                class="nb-close"
                onClick={() => close()()}
              />
            )}
          </Show>
        </header>
      </Show>
      <Show when={error()}>
        {(message) => (
          <p class="nb-error" role="alert">
            {message()}
            <Button
              onClick={() => {
                void loadBooks();
                const id = session.openNotebookId;
                if (id) void loadBook(props.workspaceId, id);
              }}
            >
              Try again
            </Button>
          </p>
        )}
      </Show>
      <Show when={loadedProject() === props.workspaceId}>
        <Show
          when={session.openNotebookId}
          fallback={
            <Show
              when={session.openNoteId === NOTES}
              fallback={
                <Library
                  workspaceId={props.workspaceId}
                  compact={!props.full}
                  onClose={props.onClose}
                  onOpen={(notebookId, noteId) => openPage(notebookId, noteId ?? null)}
                />
              }
            >
              <Wall onClose={props.onClose} onOpenUrl={props.onOpenUrl} />
            </Show>
          }
        >
          <Show when={book()}>
            {(b) => (
              <PageView
                book={b()}
                noteId={session.openNoteId}
                full={props.full}
                onFull={props.onFull}
                onClose={props.onClose}
                onOpenUrl={props.onOpenUrl}
                onBuild={props.onBuild}
              />
            )}
          </Show>
        </Show>
      </Show>
    </section>
  );
}
