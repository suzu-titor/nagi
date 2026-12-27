/**
 * The sticky notes of every project. Each is a page, so its text goes through the notebook's own
 * saving, which keeps it when a save fails and brings two windows together.
 */
import { batch, createSignal } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import { workspace } from "../../lib/app-state";
import type { Sticky, Tint } from "../../lib/commands/sticky";
import type { PageSource } from "../../lib/contracts";
import { onFlush } from "../../lib/flush";
import { call } from "../../lib/ipc";
import { isMain } from "../../lib/windows";
import { showToast } from "../../ui";
import { kept } from "../newtab/kept";
import { NO_NOTE, repairNote } from "../newtab/lists";
import {
  deletePage,
  editPage,
  flushPages,
  loadNotebooks,
  nameOf,
  notebooks,
  tell,
  withLatest,
} from "../notebook/pages";
import { showNotebook } from "../shell/view";
import { nameOfNote, sameText, split, textOf } from "./words";

/** Newest first. A note keeps its place while it is written in, so nothing jumps. */
export const [stickies, setStickies] = createStore<Sticky[]>([]);
const [loaded, setLoaded] = createSignal(false);

export { loaded };

const TINT_KEY = "nagi.sticky.tint";
const usualTint = (): Tint => {
  try {
    return (localStorage.getItem(TINT_KEY) as Tint | null) ?? "straw";
  } catch {
    return "straw";
  }
};

export const stickyOf = (id: string | null) => stickies.find((s) => s.id === id);

/** What the quick note of the new tab page held before there were sticky notes. */
const before = kept("notes", NO_NOTE, repairNote);
async function adopt(): Promise<void> {
  const workspaceId = workspace()?.id;
  if (!isMain() || !workspaceId) return;
  await before.load();
  const { text } = before.value();
  if (!before.loaded() || !text.trim()) return;
  await call("sticky_create", { workspaceId, ...split(text), sources: [], tint: "straw" });
  // Only now, so that it is never in neither place.
  before.set(NO_NOTE);
  await before.flush();
}

let loads = 0;
async function load(): Promise<void> {
  loads += 1;
  const mine = loads;
  const list = (await call("sticky_list")) ?? [];
  if (mine !== loads) return;
  setStickies(
    reconcile(
      list.map((s) => ({ ...s, ...withLatest(s) })),
      { key: "id" },
    ),
  );
  setLoaded(true);
}

let first: Promise<void> | null = null;
/** Reads them once. Whoever shows notes asks for this. */
export function loadStickies(): Promise<void> {
  first ??= adopt()
    .catch(() => {})
    .then(load)
    .catch((cause) => {
      first = null;
      tell(cause, "Your notes could not be loaded.");
    });
  return first;
}
/** After another window, or something other than this, changed them. */
export const refreshStickies = (): Promise<void> =>
  first ? first.then(load).catch(() => {}) : Promise.resolve();

/* Writing --------------------------------------------------------------- */

/** Typing is saved this often while it goes on, not only when it stops. */
const EVERY = 300;
const soon = new Map<string, ReturnType<typeof setTimeout>>();

export function editSticky(id: string, text: string, sources: PageSource[] = []): void {
  const note = stickyOf(id);
  if (!note) return;
  const parts = split(text);
  editPage(note, parts, sources);
  setStickies((s) => s.id === id, { ...parts, sources: [...unwrap(note.sources), ...sources] });
  if (soon.has(id)) return;
  soon.set(
    id,
    setTimeout(() => {
      soon.delete(id);
      void flushPages(id);
    }, EVERY),
  );
}

/** A note being written, which may not be there yet: the first words make it. */
export interface Sheet {
  id: () => string | null;
  text: () => string;
  sources: () => PageSource[];
  tint: () => Tint;
  write: (text: string) => void;
  /** Puts a passage under what is written, with where it is from. */
  add: (passage: string, source: PageSource | null) => void;
  paint: (tint: Tint) => void;
  /** Set when the first words could not be kept. */
  failed: () => boolean;
}

/** Sheets with words that are not in a note yet. */
const blank = new Set<() => Promise<void>>();
/** How many of those there are after a flush. */
export const unkeptNotes = () => blank.size;
onFlush(async () => {
  await Promise.all([...blank].map((make) => make()));
  await flushPages();
});

export function openSheet(from: { id: string } | { sources: PageSource[] }): Sheet {
  const [id, setId] = createSignal("id" in from ? from.id : null);
  const [draft, setDraft] = createSignal("");
  const [sources, setSources] = createSignal("sources" in from ? from.sources : []);
  const [tint, setTint] = createSignal(usualTint());
  const [failed, setFailed] = createSignal(false);
  const project = workspace()?.id;
  const note = () => stickyOf(id());
  let making: Promise<void> | null = null;

  const make = (): Promise<void> => {
    making ??= (async () => {
      if (!project) return;
      const [text, cited, painted] = [draft(), sources(), tint()];
      try {
        const made = await call("sticky_create", {
          ...{ workspaceId: project, ...split(text) },
          ...{ sources: cited, tint: painted },
        });
        // In one step, or the paper would show the older words that were kept for a moment and
        // lose a line that was begun since.
        batch(() => {
          // The list may have come in meanwhile with this one in it.
          if (!stickyOf(made.id)) setStickies((all) => [made, ...all]);
          setId(made.id);
          blank.delete(make);
          setFailed(false);
          const more = sources().slice(cited.length);
          if (!sameText(draft(), text) || more.length) editSticky(made.id, draft(), more);
          if (tint() !== painted) void look(made.id, { tint: tint() });
        });
      } catch {
        setFailed(true);
      }
    })().finally(() => {
      making = null;
    });
    return making;
  };
  const write = (text: string) => {
    const now = id();
    if (now) return editSticky(now, text);
    setDraft(text);
    if (!text.trim() && !making) return void blank.delete(make);
    blank.add(make);
    void make();
  };

  return {
    ...{ id, failed, write },
    text: () => {
      const now = note();
      return now ? textOf(now) : draft();
    },
    sources: () => note()?.sources ?? sources(),
    tint: () => note()?.tint ?? tint(),
    add: (passage, source) => {
      const now = note();
      const have = now ? textOf(now) : draft();
      const text = have.trim() ? `${have.trimEnd()}\n\n${passage}` : passage;
      const known = (now?.sources ?? sources()).some((s) => s.url === source?.url);
      const more = source && !known ? [source] : [];
      if (now) return editSticky(now.id, text, more);
      setSources((all) => [...all, ...more]);
      write(text);
    },
    paint: (next) => {
      try {
        localStorage.setItem(TINT_KEY, next);
      } catch {
        // The next note then begins with the usual colour.
      }
      setTint(next);
      const now = id();
      if (now) void look(now, { tint: next });
    },
  };
}

/* What can be done with one ------------------------------------------------ */

export async function look(
  id: string,
  change: Partial<Pick<Sticky, "tint" | "pinned">>,
): Promise<void> {
  const note = stickyOf(id);
  if (!note) return;
  const was = { tint: note.tint, pinned: note.pinned };
  const { workspaceId } = note;
  setStickies((s) => s.id === id, change);
  try {
    await call("sticky_look", { workspaceId, id, ...was, ...change });
  } catch (cause) {
    setStickies((s) => s.id === id, was);
    tell(cause, "The note could not be changed.");
  }
}

const drop = (id: string) => setStickies((all) => all.filter((s) => s.id !== id));

/** A note with nothing in it goes without a word. Any other can be brought back. */
export async function removeSticky(id: string): Promise<void> {
  const note = stickyOf(id);
  if (!note) return;
  if (textOf(note).trim()) {
    const named = { ...unwrap(note), title: nameOfNote(note) };
    if (await deletePage(named, () => void refreshStickies())) drop(id);
    return;
  }
  await flushPages(id);
  drop(id);
  await call("note_delete", { workspaceId: note.workspaceId, id }).catch(() => refreshStickies());
}

/** Makes it a page of a notebook in the open project. */
export async function toNotebook(id: string, notebookId: string | null): Promise<void> {
  const note = stickyOf(id);
  const toWorkspaceId = workspace()?.id;
  if (!note || !toWorkspaceId) return;
  const { workspaceId } = note;
  try {
    await flushPages(id);
    const page = await call("sticky_to_notebook", { workspaceId, id, toWorkspaceId, notebookId });
    drop(id);
    await loadNotebooks(toWorkspaceId);
    const book = notebooks.find((b) => b.id === page.notebookId);
    showToast(`Now a page in “${book ? nameOf(book) : "Notes"}”`, {
      action: {
        label: "Show",
        run: () => showNotebook({ notebookId: page.notebookId, noteId: page.id }),
      },
    });
  } catch (cause) {
    tell(cause, "The note could not be moved.");
  }
}
