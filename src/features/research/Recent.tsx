import { createEffect, createMemo, For, on, Show } from "solid-js";
import { saveSession, session, setSession, workspace } from "../../lib/app-state";
import type { Notebook } from "../../lib/contracts";
import { IconButton, openMenu } from "../../ui";
import {
  bookMenu,
  loadPreviews,
  lookFor,
  PageOut,
  previewOf,
  setEditingBook,
} from "../notebook/library";
import { ago, count } from "../notebook/library/dates";
import { flushPages, loadNotebooks, nameOf, notebooks, openPage } from "../notebook/pages";
import { openPanels, showPanel, uncoverPage } from "../shell/view";
import { many } from "./collect";
import { all } from "./state";

/** As many as the widest row holds. Narrower ones leave the last out. */
const ROW = 4;
export const latest = () => [...notebooks].sort((a, b) => b.updatedAt - a.updatedAt);
export const onRow = (id: string) =>
  latest()
    .slice(0, ROW - 1)
    .some((b) => b.id === id);

/** Opens a notebook where its picture left off: at the page that was changed last. */
export function openNotebook(id: string): void {
  if (session.openNotebookId !== id) openPage(id, previewOf(id)?.noteId ?? null);
  setSession("notebookFull", true);
  showPanel("notebook");
  saveSession();
}
/** The whole library, with the pages that hold these words when there are any. */
export function openLibrary(words = ""): void {
  lookFor(words);
  openPage(null, null);
  setSession("notebookFull", true);
  showPanel("notebook");
  saveSession();
}
export function openBeside(id: string): void {
  if (session.openNotebookId !== id) openPage(id, previewOf(id)?.noteId ?? null);
  uncoverPage();
  showPanel("notebook");
}

export function OnePreview(props: { book: Notebook }) {
  const b = () => props.book;
  const within = () => all.find((r) => r.notebookId === b().id);
  const holds = () => {
    const sources = within()?.sources;
    return sources ? many(sources, "source") : count(b().pages).toLowerCase();
  };
  const menu = () =>
    bookMenu(
      { ...b() },
      () => openNotebook(b().id),
      () => openBeside(b().id),
    );
  return (
    <li class="rs-out" data-notebook={b().id}>
      <button
        type="button"
        class="rs-out-open"
        onClick={() => openNotebook(b().id)}
        onContextMenu={(e) => openMenu(e, nameOf(b()), menu())}
      >
        <PageOut book={b()} preview={previewOf(b().id)} />
        <strong>{nameOf(b())}</strong>
        <small>
          Edited {ago(b().updatedAt)}, {holds()}
        </small>
      </button>
      <IconButton
        icon="more"
        size={14}
        label={`More for ${nameOf(b())}`}
        aria-haspopup="menu"
        onClick={(e) => openMenu(e.currentTarget, nameOf(b()), menu(), "end")}
      />
    </li>
  );
}

/** The pictures follow what is written, also in a notebook that was just over the home or beside it. */
export function usePreviews(): void {
  const load = (id: string | undefined) => {
    if (id) void loadPreviews(id).catch(() => {});
  };
  createEffect(
    on(
      [() => workspace()?.id, () => openPanels().join(","), () => session.notebookFull],
      ([id]) => {
        if (!id) return;
        // The time a notebook was edited is known only once its last words are saved.
        void flushPages()
          .catch(() => {})
          .then(() => loadNotebooks(id))
          .catch(() => {})
          .then(() => load(id));
      },
    ),
  );
  const seen = createMemo(() => notebooks.map((b) => `${b.id} ${b.updatedAt} ${b.pages}`).join());
  createEffect(on(seen, () => load(workspace()?.id), { defer: true }));
}

/** The notebooks that were written in last, each with its page drawn out. */
export function Recent() {
  return (
    <section class="rs-recent" aria-labelledby="rs-recent">
      <Show
        when={notebooks.length > 0}
        fallback={
          <button
            type="button"
            class="rs-first-book rs-out-open"
            onClick={() => setEditingBook("new")}
          >
            <PageOut />
            <span>
              <strong id="rs-recent">Start a notebook</strong>
              <small>Or ask above, and one is made for the question.</small>
            </span>
          </button>
        }
      >
        <header>
          <h2 id="rs-recent">Recent notebooks</h2>
          <button type="button" class="rs-more" onClick={() => openLibrary()}>
            View all
          </button>
        </header>
        <ul>
          <For each={latest().slice(0, ROW)}>{(book) => <OnePreview book={book} />}</For>
        </ul>
      </Show>
    </section>
  );
}
