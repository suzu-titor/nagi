/**
 * The notebooks of the open project and the pages of the open notebook. Text
 * lives here rather than in a component, so nothing typed is lost when the
 * notebook closes, a save fails or the project changes.
 */
import { open as chooseFolder } from "@tauri-apps/plugin-dialog";
import { createSignal } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import { saveSession, session, setSession, workspace } from "../../lib/app-state";
import type {
  CoverColor,
  CoverSymbol,
  CoverTexture,
  Note,
  Notebook,
  PageSource,
} from "../../lib/contracts";
import { onFlush } from "../../lib/flush";
import { AppError, call } from "../../lib/ipc";
import { showToast } from "../../ui";
import { addContext, focusComposer, notebookToAttachment, setNotice } from "../conversation";
import { loadUnseen } from "../conversation/unseen";
import { showPanel } from "../shell/view";
import { type AutosaveStatus, createNoteAutosave } from "./autosave";
import { cardsSoon, clearCards, isTemplate, loadCards } from "./cards";
import { uncovered } from "./cite";
import { writing } from "./writing";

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
    cardsSoon(draft.workspaceId);
  },
  onStatus: (id, status, cause) => {
    const why = cause instanceof AppError ? sentence(cause.message.trim()) : "";
    setStatuses(id, { status, why });
  },
});
onFlush(() => autosave.flush());

export const flushPages = (id?: string) => autosave.flush(id);
/** Another window writes in the pages too. What it saved is newer than what was saved here. */
export const forgetSaved = () => autosave.forget();
export const isSaved = (id: string) => autosave.isSaved(id);
/** How many pages have text that is not saved, in any project. Ask after a flush. */
export const unsavedPages = (): number => autosave.unsaved().length;

/**
 * Every source seen since launch. A marker that is pasted into another page, or comes back
 * with an undo, brings its source along from here.
 */
const seen = new Map<string, PageSource>();
const learn = (sources: readonly PageSource[]) => {
  for (const s of sources) seen.set(s.id, { ...unwrap(s) });
};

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
/** Does nothing for a project that is not open, as after a change that came from the one before. */
export async function loadNotebooks(workspaceId: string): Promise<void> {
  if (workspace()?.id !== workspaceId) return;
  bookLoads += 1;
  const mine = bookLoads;
  const list = await call("notebook_list", { workspaceId });
  if (mine !== bookLoads) return;
  setNotebooks(reconcile(list, { key: "id" }));
  setLoadedProject(workspaceId);
  void loadCards(workspaceId);
}

/** What is known of a project's pages, brought up to date without the notebook on screen. */
export function preparePages(workspaceId: string): Promise<void> {
  if (loadedProject() === workspaceId) return loadCards(workspaceId);
  return loadNotebooks(workspaceId).catch(() => {});
}

let pageLoads = 0;
/** The number of the load that is under way, if any. */
let pageLoad = 0;
export async function loadPages(workspaceId: string, notebookId: string): Promise<void> {
  pageLoads += 1;
  const mine = pageLoads;
  pageLoad = mine;
  try {
    const list = await call("note_list", { workspaceId, notebookId });
    if (mine !== pageLoads) return;
    for (const page of list) learn(page.sources);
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
  clearCards();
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
  learn(addSources);
  const sources = merged(next.sources, addSources);
  if (patch.body !== undefined) {
    sources.push(...uncovered(patch.body, sources).flatMap((id) => seen.get(id) ?? []));
  }
  const added = sources.slice(next.sources.length);
  autosave.change(next, added);
  setPages((p) => p.id === note.id, { ...patch, ...(added.length ? { sources } : {}) });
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
    await loadPages(workspaceId, notebookId).catch(() => {});
  }
  void loadNotebooks(note.workspaceId).catch(() => {});
  return note;
}

interface Deleted {
  what: "page" | "notebook";
  title: string;
  workspaceId: string;
  /** Returns the page that is back, if it was one. */
  restore: () => Promise<Note | null>;
}
let deleted: Deleted[] = [];
let canUndo = () => false;

const many = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
function inWords(items: Deleted[]): string {
  if (items.length === 1) return `“${items[0]?.title}”`;
  const kinds = (["notebook", "page"] as const).flatMap((what) => {
    const n = items.filter((d) => d.what === what).length;
    return n ? [many(n, what)] : [];
  });
  return kinds.join(" and ");
}

/** One Undo brings back everything that was deleted while its message was still there. */
function offerUndo(items: Deleted[], problem?: string): void {
  const all = canUndo() ? [...deleted, ...items] : items;
  deleted = all;
  canUndo = showToast(problem ?? `Deleted ${inWords(all)}`, {
    key: "deleted",
    error: problem !== undefined,
    action: { label: problem ? "Try again" : "Undo", run: () => void bringBack(all) },
  });
}

async function bringBack(items: Deleted[]): Promise<void> {
  const left: Deleted[] = [];
  let why = "";
  let last: Note | null = null;
  // Last first, so it ends where the deleting began.
  for (const item of [...items].reverse()) {
    try {
      const page = await item.restore();
      if (page && page.notebookId === loadedNotebook()) last = page;
    } catch (cause) {
      left.unshift(item);
      if (cause instanceof AppError) why = ` ${sentence(cause.message)}`;
    }
  }
  for (const id of new Set(items.map((d) => d.workspaceId))) void loadNotebooks(id).catch(() => {});
  if (left.length) offerUndo(left, `Could not bring back ${inWords(left)}.${why}`);
  if (!last) return;
  await loadPages(last.workspaceId, last.notebookId).catch(() => {});
  if (loadedNotebook() === last.notebookId) openPage(last.notebookId, last.id);
}

/** False when it is still there. `back` hears when an undo has brought it back. */
export async function deletePage(note: Note, back?: () => void): Promise<boolean> {
  const { id, workspaceId, notebookId } = note;
  try {
    await autosave.flush(id);
    await call("note_delete", { workspaceId, id });
  } catch (cause) {
    tell(cause, "The page could not be deleted.");
    return false;
  }
  autosave.hold(id);
  const at = pages.findIndex((p) => p.id === id);
  const title = nameOf(note);
  setPages((all) => all.filter((p) => p.id !== id));
  if (session.openNoteId === id) {
    // Its neighbour in the list, where templates are apart.
    const near = [...pages.slice(at), ...pages.slice(0, at).reverse()];
    const next = near.find((p) => isTemplate(p.id) === isTemplate(id)) ?? near[0];
    openPage(notebookId, next?.id ?? null);
  }
  void loadNotebooks(workspaceId).catch(() => {});
  const restore = async () => {
    const page = await call("note_restore", { workspaceId, id });
    autosave.release(id);
    back?.();
    return page;
  };
  offerUndo([{ what: "page", title, workspaceId, restore }]);
  return true;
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
    const behind = autosave.unsaved().find((d) => d.workspaceId === workspaceId);
    if (behind) {
      const problem = `“${nameOf(behind)}” has text that is not saved, so nothing was exported.`;
      showToast(`${problem} ${saveProblem(behind.id)}`.trim(), { error: true });
      return;
    }
    const directory = await chooseFolder({
      directory: true,
      multiple: false,
      title: "Choose a folder for the exported pages",
    });
    if (!directory || Array.isArray(directory)) return;
    const count = await call("note_export", {
      workspaceId,
      notebookId,
      directory,
      sources: writing().exportSources,
    });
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
  texture: CoverTexture;
  /** A new picture in base64, or null to take it off. Absent leaves it as it is. */
  picture?: string | null;
}

/** The cover without its picture, which has a command of its own. */
const printed = ({ picture: _, ...rest }: Cover) => rest;

export async function setPicture(
  { id, workspaceId }: Pick<Notebook, "id" | "workspaceId">,
  data: string | null,
): Promise<Notebook> {
  const saved = await call("notebook_set_picture", { workspaceId, id, data });
  setNotebooks((b) => b.id === id, saved);
  return saved;
}

export async function createNotebook(workspaceId: string, cover: Cover): Promise<Notebook> {
  let book = await call("notebook_create", { workspaceId, ...printed(cover) });
  if (cover.picture) {
    // The notebook is there now, so its picture alone must not make this fail.
    book = await setPicture(book, cover.picture).catch((cause) => {
      tell(cause, "The picture could not be saved.");
      return book;
    });
  }
  await loadNotebooks(workspaceId).catch(() => {});
  return book;
}

export async function updateNotebook(book: Notebook, cover: Cover): Promise<void> {
  const { id, workspaceId } = book;
  const saved = await call("notebook_update", { workspaceId, id, ...printed(cover) });
  setNotebooks((b) => b.id === id, saved);
  if (cover.picture !== undefined) await setPicture(book, cover.picture);
}

export async function pinNotebook(
  book: Notebook,
  pinned = !(book.pinned ?? book.favorite),
): Promise<void> {
  const { id, workspaceId } = book;
  try {
    const saved = await call("notebook_set_pinned", { workspaceId, id, pinned });
    setNotebooks((b) => b.id === id, saved);
    await loadNotebooks(workspaceId).catch(() => {});
    showToast(pinned ? `Pinned “${nameOf(book)}”` : `Unpinned “${nameOf(book)}”`);
  } catch (cause) {
    tell(cause, "The notebook could not be pinned.");
  }
}

export async function hideNotebook(book: Notebook, hidden: boolean): Promise<void> {
  const { id, workspaceId } = book;
  try {
    const saved = await call("notebook_set_hidden_from_ai", { workspaceId, id, hidden });
    setNotebooks((b) => b.id === id, saved);
    await loadUnseen();
    showToast(
      hidden
        ? `“${nameOf(book)}” is hidden from AI. What was sent before stays in those conversations.`
        : `AI can see “${nameOf(book)}” again`,
      { key: "unseen-book" },
    );
  } catch (cause) {
    tell(cause, "The notebook could not be changed.");
  }
}

export async function archiveNotebook(book: Notebook, archived = !book.archived): Promise<void> {
  const { id, workspaceId } = book;
  try {
    const saved = await call("notebook_set_archived", { workspaceId, id, archived });
    setNotebooks((b) => b.id === id, saved);
    if (archived && session.openNotebookId === id) openPage(null, null);
    await loadNotebooks(workspaceId).catch(() => {});
    showToast(archived ? `Archived “${nameOf(book)}”` : `Restored “${nameOf(book)}”`, {
      key: "archive-book",
      action: archived
        ? {
            label: "Undo",
            run: () => void archiveNotebook(saved, false),
          }
        : undefined,
    });
  } catch (cause) {
    tell(cause, "The notebook could not be archived.");
  }
}

export async function reorderNotebooks(workspaceId: string, ids: string[]): Promise<void> {
  const byId = new Map(unwrap(notebooks).map((b) => [b.id, b]));
  const ordered: Notebook[] = [];
  for (let i = 0; i < ids.length; i += 1) {
    const found = byId.get(ids[i] as string);
    if (found) {
      ordered.push({ ...found, position: i });
      byId.delete(found.id);
    }
  }
  for (const rest of byId.values()) ordered.push(rest);
  setNotebooks(reconcile(ordered, { key: "id" }));
  try {
    await call("notebook_reorder", { workspaceId, ids });
  } catch (cause) {
    tell(cause, "The order could not be saved.");
    await loadNotebooks(workspaceId).catch(() => {});
  }
}

export async function transferNotebook(
  book: Notebook,
  toWorkspaceId: string,
  toProjectName: string,
  mode: "move" | "copy",
): Promise<boolean> {
  const { id, workspaceId } = book;
  try {
    await autosave.flush();
    await call("notebook_transfer", { workspaceId, id, toWorkspaceId, mode });
    if (mode === "move" && session.openNotebookId === id) {
      openPage(null, null);
    }
    await loadNotebooks(workspaceId).catch(() => {});
    showToast(
      mode === "move"
        ? `Moved “${nameOf(book)}” to ${toProjectName}`
        : `Copied “${nameOf(book)}” to ${toProjectName}`,
    );
    return true;
  } catch (cause) {
    tell(
      cause,
      mode === "move" ? "The notebook could not be moved." : "The notebook could not be copied.",
    );
    return false;
  }
}

export async function attachNotebookToConversation(book: Notebook): Promise<void> {
  try {
    await autosave.flush();
    const list = await call("note_list", { workspaceId: book.workspaceId, notebookId: book.id });
    const { attachment, omitted } = notebookToAttachment(book, list);
    showPanel("agent");
    addContext(attachment);
    if (omitted > 0) {
      setNotice(
        `${omitted} ${omitted === 1 ? "page was" : "pages were"} left out of “${nameOf(book)}” to fit.`,
      );
    }
    focusComposer();
  } catch (cause) {
    tell(cause, "The notebook could not be added to the conversation.");
  }
}

export async function deleteNotebook(book: Notebook): Promise<void> {
  const { id, workspaceId } = book;
  const title = nameOf(book);
  let inside: Note[];
  try {
    // Typing in one of its pages must be there again after an undo.
    await autosave.flush();
    inside = await call("note_list", { workspaceId, notebookId: id });
    await call("notebook_delete", { workspaceId, id });
  } catch (cause) {
    tell(cause, "The notebook could not be deleted.");
    return;
  }
  for (const page of inside) autosave.hold(page.id);
  setNotebooks((all) => all.filter((b) => b.id !== id));
  if (session.openNotebookId === id) openPage(null, null);
  const restore = async () => {
    await call("notebook_restore", { workspaceId, id });
    for (const page of inside) autosave.release(page.id);
    return null;
  };
  offerUndo([{ what: "notebook", title, workspaceId, restore }]);
}
