/**
 * The research of the open project, and the sources and highlights of the one
 * that is open. Everything is saved by the native side at once; this is a copy.
 */
import { createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { session, workspace } from "../../lib/app-state";
import type {
  Highlight,
  HighlightColor,
  Place,
  Research,
  ResearchFolder,
  ResearchSource,
  SourceText,
} from "../../lib/commands/research";
import type { PageBlock } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { showToast } from "../../ui";

/** Every research of the project, opened last first. */
export const [all, setAll] = createStore<Research[]>([]);
/** The newest sources of the project, for the home. */
export const [saved, setSaved] = createStore<ResearchSource[]>([]);
export const [folders, setFolders] = createStore<ResearchFolder[]>([]);
export const [sources, setSources] = createStore<ResearchSource[]>([]);
export const [highlights, setHighlights] = createStore<Highlight[]>([]);
/** The research whose sources these are. */
export const [loaded, setLoaded] = createSignal<string | null>(null);
/** The project whose research is listed. */
export const [listed, setListed] = createSignal<string | null>(null);

export const current = (): Research | undefined => all.find((r) => r.id === session.research.id);
export const sourceOf = (id: string | null): ResearchSource | undefined =>
  sources.find((s) => s.id === id);

export const HIGHLIGHT_COLORS: { value: HighlightColor; name: string }[] = [
  { value: "amber", name: "Amber" },
  { value: "green", name: "Green" },
  { value: "rose", name: "Rose" },
  { value: "violet", name: "Violet" },
];

/** Says what failed. The native side already explains itself in plain words. */
export function tell(cause: unknown, fallback: string): void {
  showToast(cause instanceof AppError ? cause.message : fallback, { error: true });
}
/** Does something, and says why when it did not work. */
export async function attempt<T>(fallback: string, work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (cause) {
    tell(cause, fallback);
    return undefined;
  }
}
const undo = (message: string, back: () => Promise<unknown>) =>
  showToast(message, {
    key: "research",
    action: {
      label: "Undo",
      run: () => void attempt("It could not be brought back.", back),
    },
  });

const inProject = (): string => {
  const id = workspace()?.id;
  if (!id) throw new AppError("invalid", "Open a project first.");
  return id;
};

/* Loading -------------------------------------------------------------- */

let lists = 0;
export async function loadAll(): Promise<void> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return;
  lists += 1;
  const mine = lists;
  const [research, newest] = await Promise.all([
    call("research_list", { workspaceId }),
    call("research_source_list", { workspaceId, researchId: null }),
  ]);
  if (mine !== lists || workspace()?.id !== workspaceId) return;
  setAll(reconcile(research, { key: "id" }));
  setSaved(reconcile(newest, { key: "id" }));
  setListed(workspaceId);
}
/** Counts and names on the home may have changed. It never holds anything up. */
export const refresh = () => void loadAll().catch(() => {});

let loads = 0;
export async function loadSources(researchId: string): Promise<void> {
  const workspaceId = inProject();
  loads += 1;
  const mine = loads;
  if (loaded() !== researchId) clearSources();
  const within = { workspaceId, researchId };
  const [list, marks, kept] = await Promise.all([
    call("research_source_list", within),
    call("research_highlight_list", within),
    call("research_folder_list", within),
  ]);
  if (mine !== loads) return;
  setSources(reconcile(list, { key: "id" }));
  setHighlights(reconcile(marks, { key: "id" }));
  setFolders(reconcile(kept, { key: "id" }));
  setLoaded(researchId);
}
export function clearSources(): void {
  setLoaded(null);
  setSources(reconcile([]));
  setHighlights(reconcile([]));
  setFolders(reconcile([]));
  texts.clear();
}
export function clearAll(): void {
  lists += 1;
  loads += 1;
  setListed(null);
  setAll(reconcile([]));
  setSaved(reconcile([]));
  clearSources();
}
const reload = async () => {
  const open = loaded();
  await Promise.all([loadAll(), open ? loadSources(open) : null]);
};

/** Kept texts that were read since the research was opened, by source. */
const texts = new Map<string, PageBlock[]>();
export async function textOf(id: string, opened = false): Promise<PageBlock[]> {
  const known = texts.get(id);
  if (known && !opened) return known;
  const blocks = await call("research_source_text", { workspaceId: inProject(), id, opened });
  texts.set(id, blocks);
  if (opened) {
    setSources((s) => s.id === id, { read: true, openedAt: Date.now() });
    refresh();
  }
  return blocks;
}

/* Research ------------------------------------------------------------- */

type Editable = Pick<Research, "title" | "question" | "status" | "archived">;
export async function updateResearch(item: Research, patch: Partial<Editable>): Promise<Research> {
  const { id, workspaceId, title, question, status, archived } = item;
  const next = { title, question, status, archived, ...patch };
  const done = await call("research_update", { workspaceId, id, ...next });
  setAll((r) => r.id === id, done);
  return done;
}

export async function favoriteResearch(item: Research): Promise<void> {
  const { id, workspaceId } = item;
  const favorite = !item.favorite;
  await call("research_set_favorite", { workspaceId, id, favorite });
  setAll((r) => r.id === id, { favorite });
}

export async function deleteResearch({ id, workspaceId, title }: Research): Promise<void> {
  await call("research_delete", { workspaceId, id });
  setAll((list) => list.filter((r) => r.id !== id));
  refresh();
  undo(`Deleted “${title}”. Its notebook is still in Notebooks.`, async () => {
    await call("research_restore", { workspaceId, id });
    if (workspace()?.id === workspaceId) await loadAll();
  });
}

/* Folders -------------------------------------------------------------- */

const within = () => ({ workspaceId: inProject(), researchId: loaded() ?? "" });
export async function createFolder(name: string): Promise<ResearchFolder> {
  const folder = await call("research_folder_create", { ...within(), name });
  setFolders(folders.length, folder);
  return folder;
}
export async function renameFolder(id: string, name: string): Promise<void> {
  await call("research_folder_rename", { ...within(), id, name });
  setFolders((f) => f.id === id, "name", name.trim());
}
export async function deleteFolder(folder: ResearchFolder): Promise<void> {
  const place = { ...within(), id: folder.id };
  const { name } = folder;
  await call("research_folder_delete", place);
  await reload();
  undo(`Deleted the folder “${name}”. Its sources are still in the list.`, async () => {
    await call("research_folder_restore", place);
    await reload();
  });
}

/* Sources -------------------------------------------------------------- */

export function placeSource(source: ResearchSource): void {
  const at = sources.findIndex((s) => s.id === source.id);
  setSources(at < 0 ? sources.length : at, source);
}
export async function updateSource(
  source: ResearchSource,
  patch: Partial<Pick<ResearchSource, "title" | "tags" | "read">>,
): Promise<void> {
  const { id, title, tags, read } = source;
  const next = { title, tags: [...tags], read, ...patch };
  const done = await call("research_source_update", { workspaceId: inProject(), id, ...next });
  setSources((s) => s.id === id, reconcile(done));
  refresh();
}
export async function setText(id: string, title: string, text: SourceText): Promise<void> {
  const workspaceId = inProject();
  const done = await call("research_source_set_text", { workspaceId, id, title, text });
  texts.delete(id);
  if (done.researchId !== loaded()) return;
  setSources((s) => s.id === id, reconcile(done));
  // Highlights may have moved with their words.
  await loadSources(done.researchId);
}
/** `position` counts among the sources of that folder. Null is last. */
export async function moveSource(
  id: string,
  folderId: string | null,
  position: number | null,
): Promise<void> {
  await call("research_source_move", { workspaceId: inProject(), id, folderId, position });
  const open = loaded();
  if (open) await loadSources(open);
}
export async function deleteSource({ id, title }: ResearchSource): Promise<void> {
  const place = { workspaceId: inProject(), id };
  await call("research_source_delete", place);
  setSources((list) => list.filter((s) => s.id !== id));
  setHighlights((list) => list.filter((h) => h.sourceId !== id));
  refresh();
  undo(`Removed “${title}”`, async () => {
    await call("research_source_restore", place);
    await reload();
  });
}

/* Highlights ----------------------------------------------------------- */

const recount = (sourceId: string) =>
  setSources(
    (s) => s.id === sourceId,
    "highlights",
    highlights.filter((h) => h.sourceId === sourceId).length,
  );
export async function addHighlight(
  sourceId: string,
  place: Place,
  color: HighlightColor,
): Promise<Highlight> {
  const workspaceId = inProject();
  const made = await call("research_highlight_add", {
    ...{ workspaceId, sourceId, place, color, note: "" },
  });
  setHighlights(highlights.length, made);
  recount(sourceId);
  return made;
}
export async function updateHighlight(
  { id, color, note }: Highlight,
  patch: Partial<Pick<Highlight, "color" | "note">>,
): Promise<void> {
  const workspaceId = inProject();
  const next = { color, note, ...patch };
  const done = await call("research_highlight_update", { workspaceId, id, ...next });
  setHighlights((h) => h.id === id, reconcile(done));
}
export async function deleteHighlight({ id, sourceId }: Highlight): Promise<void> {
  const place = { workspaceId: inProject(), id };
  await call("research_highlight_delete", place);
  setHighlights((list) => list.filter((h) => h.id !== id));
  recount(sourceId);
  undo("Deleted the highlight", async () => {
    const back = await call("research_highlight_restore", place);
    if (!sourceOf(sourceId)) return;
    setHighlights(highlights.length, back);
    recount(sourceId);
  });
}
/** In the order the source reads. Those whose words are gone come last. */
export function inOrder(list: readonly Highlight[]): Highlight[] {
  const at = (h: Highlight) => (h.place ? Number(h.place.blockId.replace(/\D/g, "")) : 1e9);
  return [...list].sort((a, b) => at(a) - at(b) || (a.place?.start ?? 0) - (b.place?.start ?? 0));
}

/* Chosen sources ------------------------------------------------------- */

const [picked, setPicked] = createSignal<readonly string[]>([]);
/** The sources that are ticked, in the order of the list. */
export const chosen = (): ResearchSource[] => {
  const ids = new Set(picked());
  return sources.filter((s) => ids.has(s.id));
};
export const isChosen = (id: string) => picked().includes(id);
export const choose = (id: string, on = !isChosen(id)) =>
  setPicked([...picked().filter((p) => p !== id), ...(on ? [id] : [])]);
export const chooseNone = () => setPicked([]);
