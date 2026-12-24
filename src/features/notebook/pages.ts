/**
 * The notebooks of the open project and the pages of the open notebook. Text
 * lives here rather than in a component, so nothing typed is lost when the
 * notebook closes, a save fails or the project changes.
 */
import { open as chooseFolder } from "@tauri-apps/plugin-dialog";
import { createSignal } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import { saveSession, session, setSession } from "../../lib/app-state";
import type { CoverColor, CoverSymbol, Note, Notebook, PageSource } from "../../lib/contracts";
import { onFlush } from "../../lib/flush";
import { AppError, call } from "../../lib/ipc";
import { showToast } from "../../ui";
import { type AutosaveStatus, createNoteAutosave } from "./autosave";

export const [notebooks, setNotebooks] = createStore<Notebook[]>([]);
/** In page order, with the text as it reads now. */
export const [pages, setPages] = createStore<Note[]>([]);
/** The notebook whose pages are loaded. */
export const [loadedNotebook, setLoadedNotebook] = createSignal<string | null>(null);
const [statuses, setStatuses] = createStore<
  Record<string, { status: AutosaveStatus; why: string }>
>({});

export const saveStatus = (id: string): AutosaveStatus => statuses[id]?.status ?? "idle";
/** Why a page is not saved, as whole sentences. Empty when there is nothing to say. */
export const saveProblem = (id: string): string => statuses[id]?.why ?? "";
export const nameOf = (item: { title: string }) => item.title.trim() || "Untitled";
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

const autosave = createNoteAutosave({
  save: async (draft) => {
    const saved = await call("note_update", { ...draft });
    setPages((p) => p.id === saved.id, "updatedAt", saved.updatedAt);
  },
  onStatus: (id, status, cause) => {
    const why = cause instanceof AppError ? sentence(cause.message.trim()) : "";
    setStatuses(id, { status, why });
  },
});
onFlush(() => autosave.flush());

export const flushPages = (id?: string) => autosave.flush(id);
export const isSaved = (id: string) => autosave.isSaved(id);
/** How many pages have text that is not saved, in any project. Ask after a flush. */
export const unsavedPages = (): number => autosave.unsaved().length;

const merged = (have: PageSource[], more: PageSource[]) => [
  ...have,
  ...more.filter((s) => !have.some((h) => h.id === s.id)),
];

/** A page as it reads now. What was typed here is newer than any list. */
export function withLatest(note: Note): Note {
  const mine = autosave.latest(note.id);
  if (!mine) return note;
  const { title, body, addSources } = mine;
  return { ...note, title, body, sources: merged(note.sources, addSources) };
}

/** Says what failed. The native side already explains itself in plain words. */
export function tell(cause: unknown, fallback: string): void {
  showToast(cause instanceof AppError ? cause.message : fallback, { error: true });
}

/* Loading -------------------------------------------------------------- */

const [loadedProject, setLoadedProject] = createSignal<string | null>(null);

/** The project whose notebooks are loaded. */
export { loadedProject };

let bookLoads = 0;
export async function loadNotebooks(workspaceId: string): Promise<void> {
  bookLoads += 1;
  const mine = bookLoads;
  const list = await call("notebook_list", { workspaceId });
  if (mine !== bookLoads) return;
  setNotebooks(reconcile(list, { key: "id" }));
  setLoadedProject(workspaceId);
}

let pageLoads = 0;
export async function loadPages(workspaceId: string, notebookId: string): Promise<void> {
  pageLoads += 1;
/** The number of the load that is under way, if any. */
let pageLoad = 0;
  const mine = pageLoads;
  pageLoad = mine;
  try {
    const list = await call("note_list", { workspaceId, notebookId });
    if (mine !== pageLoads) return;
    setPages(reconcile(list.map(withLatest), { key: "id" }));
    setLoadedNotebook(notebookId);
  } finally {
    if (pageLoad === mine) pageLoad = 0;
  }
}

/** Forgets what is on screen. Unsaved text is still being saved. */
export function clearPages(): void {
  pageLoads += 1;
  setPages(reconcile([]));
  setLoadedNotebook(null);
}

/** Leaves the previous project. True when there was one to leave. */
export function leaveProject(next: string): boolean {
  const from = loadedProject();
  if (from === null || from === next) return false;
  bookLoads += 1;
  setNotebooks(reconcile([]));
  setLoadedProject(null);
  clearPages();
  return true;
}

/** Shows a page, a notebook, or the library when both are null. */
export function openPage(notebookId: string | null, noteId: string | null): void {
  setSession({ openNotebookId: notebookId, openNoteId: noteId });
  saveSession();
}

/* Pages ---------------------------------------------------------------- */

/** Takes a change to a page. `addSources` is saved together with the text that cites it. */
export function editPage(
  note: Note,
  patch: { title?: string; body?: string },
  addSources: PageSource[] = [],
): void {
  const next = { ...withLatest(unwrap(note)), ...patch };
  autosave.change(next, addSources);
  setPages((p) => p.id === note.id, {
    ...patch,
    ...(addSources.length ? { sources: merged(next.sources, addSources) } : {}),
  });
}

export async function createPage(request: {
  workspaceId: string;
  notebookId: string | null;
  title: string;
  body?: string;
  sources?: PageSource[];
}): Promise<Note> {
  const note = await call("note_create", { body: "", sources: [], ...request });
  const { workspaceId, notebookId } = note;
  const shown = notebookId === loadedNotebook();
  // A list that arrived meanwhile may have it already.
  if (shown && !pages.some((p) => p.id === note.id)) setPages(pages.length, note);
  if (notebookId === session.openNotebookId && (pageLoad || !shown)) {
    // A list that is on its way may have left before this page existed.
    await loadPages(note.workspaceId, note.notebookId).catch(() => {});
  }
  void loadNotebooks(note.workspaceId).catch(() => {});
  return note;
}

export async function deletePage(note: Note): Promise<void> {
  const { id, workspaceId, notebookId } = note;
  try {
    await autosave.flush(id);
    await call("note_delete", { workspaceId, id });
  } catch (cause) {
    tell(cause, "The page could not be deleted.");
    return;
  }
  autosave.hold(id);
  const at = pages.findIndex((p) => p.id === id);
  const title = nameOf(note);
  setPages((all) => all.filter((p) => p.id !== id));
  if (session.openNoteId === id) {
    openPage(notebookId, (pages[at] ?? pages[at - 1])?.id ?? null);
  }
  void loadNotebooks(workspaceId).catch(() => {});
  showToast(`Deleted “${title}”`, {
    action: {
      label: "Undo",
      run: () =>
        void call("note_restore", { workspaceId, id })
          .then(async (back) => {
            autosave.release(id);
            void loadNotebooks(workspaceId).catch(() => {});
            if (loadedNotebook() !== back.notebookId) return;
            await loadPages(workspaceId, back.notebookId);
            openPage(back.notebookId, id);
          })
          .catch((cause) => tell(cause, "The page could not be brought back.")),
    },
  });
}

/** Puts a page at a place in its notebook, or into another one. */
export async function movePage(
  note: Note,
  notebookId: string,
  position: number | null,
): Promise<void> {
  const { id, workspaceId } = note;
  const at = pages.findIndex((p) => p.id === id);
  const stays = notebookId === note.notebookId;
  if (stays && (position === at || position === null)) return;
  const moved = at >= 0 ? { ...unwrap(note) } : null;
  if (moved) {
    // Shown at once, so holding Alt and an arrow key keeps up.
    const others = unwrap(pages).filter((p) => p.id !== id);
    if (stays) others.splice(position ?? others.length, 0, moved);
    setPages(reconcile(others, { key: "id" }));
  }
  try {
    await autosave.flush(id);
    await call("note_move", { workspaceId, id, notebookId, position });
    if (!stays) {
      if (session.openNoteId === id) openPage(notebookId, id);
      const book = notebooks.find((b) => b.id === notebookId);
      showToast(`Moved to “${book ? nameOf(book) : "notebook"}”`);
    }
    void loadNotebooks(workspaceId).catch(() => {});
  } catch (cause) {
    tell(cause, "The page could not be moved.");
    const now = loadedNotebook();
    if (now) await loadPages(workspaceId, now).catch(() => {});
  }
}

export async function removeSource(note: Note, source: PageSource): Promise<void> {
  const { id, workspaceId } = note;
  const gone = { ...unwrap(source) };
  try {
    await autosave.flush(id);
    autosave.dropSource(id, gone.id);
    await call("note_remove_source", { workspaceId, id, sourceId: gone.id });
  } catch (cause) {
    tell(cause, "The source could not be removed.");
    return;
  }
  setPages(
    (p) => p.id === id,
    "sources",
    (all) => all.filter((s) => s.id !== gone.id),
  );
  showToast("Source removed", {
    action: {
      label: "Undo",
      run: () => {
        const now = pages.find((p) => p.id === id);
        if (now) editPage(now, {}, [gone]);
      },
    },
  });
}

/** Null exports every notebook of the project. */
export async function exportPages(workspaceId: string, notebookId: string | null): Promise<void> {
  try {
    await autosave.flush();
    const directory = await chooseFolder({
      directory: true,
      multiple: false,
      title: "Choose a folder for the exported pages",
    });
    if (!directory || Array.isArray(directory)) return;
    const count = await call("note_export", { workspaceId, notebookId, directory });
    showToast(
      count === 0
        ? "There are no pages to export"
        : `Exported ${count} ${count === 1 ? "page" : "pages"}`,
    );
  } catch (cause) {
    tell(cause, "The pages could not be exported.");
  }
}

/* Notebooks ------------------------------------------------------------ */

export interface Cover {
  title: string;
  color: CoverColor;
  symbol: CoverSymbol;
}

export async function createNotebook(workspaceId: string, cover: Cover): Promise<Notebook> {
  const book = await call("notebook_create", { workspaceId, ...cover });
  await loadNotebooks(workspaceId).catch(() => {});
  return book;
}

export async function updateNotebook(book: Notebook, cover: Cover): Promise<void> {
  const { id, workspaceId } = book;
  const saved = await call("notebook_update", { workspaceId, id, ...cover });
  setNotebooks((b) => b.id === id, saved);
}

export async function deleteNotebook(book: Notebook): Promise<void> {
  const { id, workspaceId } = book;
  const title = nameOf(book);
  try {
    // Typing in one of its pages must be there again after an undo.
    await autosave.flush();
    await call("notebook_delete", { workspaceId, id });
  } catch (cause) {
    tell(cause, "The notebook could not be deleted.");
    return;
  }
  setNotebooks((all) => all.filter((b) => b.id !== id));
  if (session.openNotebookId === id) openPage(null, null);
  showToast(`Deleted “${title}”`, {
    action: {
      label: "Undo",
      run: () =>
        void call("notebook_restore", { workspaceId, id })
    const behind = autosave.unsaved().find((d) => d.workspaceId === workspaceId);
    if (behind) {
      const problem = `“${nameOf(behind)}” has text that is not saved, so nothing was exported.`;
      showToast(`${problem} ${saveProblem(behind.id)}`.trim(), { error: true });
      return;
    }
          .then(() => loadNotebooks(workspaceId))
          .catch((cause) => tell(cause, "The notebook could not be brought back.")),
    },
  });
}
