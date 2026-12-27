/**
 * Brings things into the open research: a page, a passage, an address, a file or a
 * notebook page. Each keeps the text as it was read, and says so when there was none.
 */
import { createStore } from "solid-js/store";
import { runtime, saveSession, session, setSession, tabs, workspace } from "../../lib/app-state";
import type { NewSource, Research, ResearchSource } from "../../lib/commands/research";
import type { Note, PageCapture } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { elsewhere } from "../../lib/windows";
import { showToast } from "../../ui";
import { newTab, selectTab } from "../browser/tab-actions";
import { samePage } from "../conversation";
import { siteName, siteUrl } from "../shell/sites";
import { tabTitle } from "../shell/tab-title";
import { setFocusedSide, setNarrowPane, uncoverPage } from "../shell/view";
import { keptText, noText, textKind } from "./blocks";
import { openSource } from "./place";
import {
  all,
  attempt,
  current,
  highlights,
  loaded,
  placeSource,
  refresh,
  setText,
  sourceOf,
  tell,
} from "./state";

/** A page may show its frame before its text, so little text is read once more. */
const LITTLE = 200;
const LOAD_LIMIT = 25_000;
/** After this, a page is read even while pictures or adverts are still arriving. */
const SLOW = 6_000;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export const many = (n: number, one: string, more = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : more}`;
export const listed = (names: string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
export const quoted = (title: string) =>
  `“${title.length > 60 ? `${title.slice(0, 59).trimEnd()}…` : title}”`;

/** Sources whose page is being loaded and read right now. */
export const [reading, setReading] = createStore<Record<string, boolean>>({});

/* Adding --------------------------------------------------------------- */

export const fromCapture = ({ scope, source, blocks, omitted }: PageCapture): NewSource => ({
  ...{ kind: scope, url: source.url, path: null, noteId: null },
  title: source.title.trim() || siteName(source.url),
  text: { capturedAt: source.capturedAt, blocks, omitted },
});

interface Added {
  source: ResearchSource;
  /** False when it was there before. */
  added: boolean;
}

export async function add(research: Research, source: NewSource): Promise<Added> {
  const { id: researchId, workspaceId } = research;
  const done = await call("research_source_add", { workspaceId, researchId, source });
  if (loaded() === researchId) placeSource(done.source);
  // It was only an address so far. Now there is text for it.
  if (!done.added && !done.source.characters && source.text.blocks.length) {
    const { id } = done.source;
    if (loaded() === researchId) await setText(id, source.title, source.text);
    else {
      const { title, text } = source;
      await call("research_source_set_text", { workspaceId, id, title, text });
    }
  }
  refresh();
  return done;
}

const show = (research: Research, id: string) => ({
  label: "Open",
  run: () => {
    if (session.research.id === research.id) openSource(id);
  },
});

function sayAdded(research: Research, { source, added }: Added): void {
  const words = added ? "Added" : "Already here:";
  const where = added ? ` to ${quoted(research.title)}` : "";
  showToast(`${words} ${quoted(source.title)}${where}`, {
    ...(session.research.id === research.id ? { action: show(research, source.id) } : {}),
  });
}

const openResearch = (id?: string): Research => {
  const research = id ? all.find((r) => r.id === id) : current();
  if (!research) throw new AppError("invalid", "Open a research project first.");
  return { ...research };
};

/** Why a page gave no text, to follow its name. */
export function whyNot(cause: unknown, tabId: string): string {
  const code = cause instanceof AppError ? cause.code : "";
  if (runtime[tabId]?.error) return "did not load";
  if (code === "unreadable") return "has no text that Nagi can read";
  if (code === "page_changed") return "changed while Nagi was reading it";
  return runtime[tabId]?.live ? "could not be read" : "is not loaded";
}

const read = (workspaceId: string, id: string, scope: PageCapture["scope"]) =>
  call("browser_read", { workspaceId, id, scope });

/** The page of a tab. One that cannot be read is kept by its address, and that is said. */
async function addTab(research: Research, tabId: string): Promise<Added & { why?: string }> {
  try {
    const capture = await read(research.workspaceId, tabId, "page");
    if (capture) return await add(research, fromCapture(capture));
    throw new AppError("unreadable", "");
  } catch (cause) {
    const tab = tabs.find((t) => t.id === tabId);
    const url = siteUrl(runtime[tabId]?.url ?? tab?.url ?? "");
    const mine = cause instanceof AppError && ["invalid", "io", "limit"].includes(cause.code);
    if (!tab || !url || mine) throw cause;
    const address = { kind: "page", url, path: null, noteId: null } as const;
    const kept = await add(research, { ...address, title: tabTitle(tab), text: noText() });
    return kept.source.characters ? kept : { ...kept, why: whyNot(cause, tabId) };
  }
}

/** Open tabs, or the one on screen, into a research. */
export async function addTabs(tabIds: string[], into?: string): Promise<void> {
  await attempt("The page could not be added.", async () => {
    const research = openResearch(into);
    const done: Awaited<ReturnType<typeof addTab>>[] = [];
    // One after another, so the list has the order they were chosen in.
    for (const id of tabIds) done.push(await addTab(research, id));
    const [only] = done;
    const bare = done.filter((d) => d.why);
    if (bare.length) {
      const reasons = bare.map((d) => `${quoted(d.source.title)} ${d.why}`);
      const kept =
        bare.length === 1 ? "only its address was kept" : "only their addresses were kept";
      showToast(`${listed(reasons)}, so ${kept}. Open it from the list to read it.`);
    } else if (done.length === 1 && only) sayAdded(research, only);
    else {
      const fresh = done.filter((d) => d.added).length;
      showToast(
        fresh
          ? `Added ${many(fresh, "source")} to ${quoted(research.title)}`
          : "These pages were already in the list",
      );
    }
  });
}

/** What is selected on a page, as a source of its own. */
export async function addSelection(tabId: string): Promise<void> {
  await attempt("The passage could not be added.", async () => {
    const research = openResearch();
    const capture = await read(research.workspaceId, tabId, "selection");
    if (!capture) return void showToast("Select some text on the page first.");
    sayAdded(research, await add(research, fromCapture(capture)));
  });
}

/** A file of the project, as a source. */
export async function fromFile(workspaceId: string, path: string): Promise<NewSource> {
  const { text } = await call("file_read", { workspaceId, path });
  const kept = keptText(text, textKind(path));
  if (!kept.blocks.length) throw new AppError("invalid", "This file has no text.");
  const title = path.split("/").at(-1) ?? path;
  return { kind: "file", url: null, path, noteId: null, title, text: kept };
}
/** A page of a notebook, as a source. */
export function fromNote(note: Note): NewSource {
  const text = keptText(note.body, "markdown");
  if (!text.blocks.length) throw new AppError("invalid", "This page has no text yet.");
  const title = note.title.trim() || "Untitled";
  return { kind: "note", url: null, path: null, noteId: note.id, title, text };
}

/** Text of the project's own files. */
export async function addFile(path: string): Promise<boolean> {
  const done = await attempt("The file could not be added.", async () => {
    const research = openResearch();
    sayAdded(research, await add(research, await fromFile(research.workspaceId, path)));
    return true;
  });
  return done === true;
}

export async function addNote(note: Note): Promise<boolean> {
  const done = await attempt("The page could not be added.", async () => {
    const research = openResearch();
    sayAdded(research, await add(research, fromNote(note)));
    return true;
  });
  return done === true;
}

/* Live pages ----------------------------------------------------------- */

/** Brings a page into view, in its own tab when it is open. Returns the tab. */
export async function openLive(url: string): Promise<string | null> {
  if (elsewhere("research", { kind: "page", url })) return null;
  if (session.layout === "build") setSession("layout", "research");
  uncoverPage();
  setNarrowPane("document");
  setFocusedSide("main");
  const open = tabs.find((t) => samePage(runtime[t.id]?.url ?? t.url, url));
  if (open) selectTab(open.id);
  else await newTab(url);
  saveSession();
  return session.activeTabId;
}

/** Waits for a page that was just opened, and reads it once its text is there. */
export async function readLoaded(workspaceId: string, tabId: string): Promise<PageCapture> {
  const start = Date.now();
  const end = start + LOAD_LIMIT;
  let before = 0;
  let best: PageCapture | null = null;
  let last: unknown = new AppError("unavailable", "");
  for (let tries = 0; Date.now() < end && tries < 4; ) {
    if (workspace()?.id !== workspaceId || !tabs.some((t) => t.id === tabId)) {
      throw new AppError("page_changed", "");
    }
    const page = runtime[tabId];
    if (page?.error) throw new AppError("unavailable", "");
    const loading = page?.loading;
    if (page?.live && (!loading || Date.now() - start > SLOW)) {
      if (!loading) tries += 1;
      try {
        const now = await read(workspaceId, tabId, "page");
        if (now && now.characters >= (best?.characters ?? 0)) best = now;
        // Of a page still loading, only text that has stopped growing is all of it.
        const whole = !loading || now?.characters === before;
        if (now && now.characters >= LITTLE && whole) return now;
        before = now?.characters ?? 0;
      } catch (cause) {
        last = cause;
      }
    }
    await pause(400);
  }
  if (best?.characters) return best;
  throw last;
}

/** Opens a source's page and keeps its text as it is now. */
async function readLive(source: ResearchSource): Promise<void> {
  const workspaceId = workspace()?.id;
  if (!workspaceId || !source.url || reading[source.id]) return;
  const research = openResearch(source.researchId);
  setReading(source.id, true);
  let tabId: string | null = null;
  try {
    tabId = await openLive(source.url);
    if (!tabId) return;
    const capture = await readLoaded(workspaceId, tabId);
    const { title, text } = fromCapture(capture);
    if (workspace()?.id !== workspaceId) return;
    // A name the person gave stays.
    const named = source.title !== siteName(source.url) && source.characters > 0;
    await setText(source.id, named ? source.title : title, text);
    const kept = sourceOf(source.id)?.title ?? title;
    showToast(`Kept the text of ${quoted(kept)}`, {
      action: show(research, source.id),
    });
  } catch (cause) {
    if (workspace()?.id !== workspaceId) return;
    const why = tabId ? whyNot(cause, tabId) : "could not be opened";
    const name = quoted(sourceOf(source.id)?.title ?? source.title);
    showToast(
      `${name} ${why}. ${source.characters ? "The text from before is still kept." : "Only its address is kept."}`,
      {
        error: true,
      },
    );
  } finally {
    setReading(source.id, false);
  }
}

/** Adds an address at once and reads its page as it loads. False when it is not one. */
export async function addAddress(typed: string): Promise<boolean> {
  const url = siteUrl(typed);
  if (!url) return false;
  await attempt("The address could not be added.", async () => {
    const research = openResearch();
    const page = { kind: "page", url, path: null, noteId: null } as const;
    const done = await add(research, { ...page, title: siteName(url), text: noText() });
    if (done.source.characters) return sayAdded(research, done);
    void readLive(done.source);
  });
  return true;
}

const lost = (id: string) => highlights.filter((h) => h.sourceId === id && !h.place).length;

/** Reads a source again from where it came from. A passage stays as it was selected. */
export async function readAgain(source: ResearchSource): Promise<void> {
  const before = lost(source.id);
  if (source.kind === "page") await readLive(source);
  else {
    const done = await attempt("It could not be read again.", async () => {
      const { workspaceId } = openResearch();
      let text = noText();
      if (source.path) {
        const file = await call("file_read", { workspaceId, path: source.path });
        text = keptText(file.text, textKind(source.path));
      } else {
        const notes = await call("note_list", { workspaceId, notebookId: null });
        const note = notes.find((n) => n.id === source.noteId);
        if (!note) throw new AppError("not_found", "That notebook page was deleted.");
        text = keptText(note.body, "markdown");
      }
      if (!text.blocks.length) throw new AppError("invalid", "There is no text in it now.");
      await setText(source.id, source.title, text);
      return true;
    });
    if (!done) return;
    showToast(`Kept the text of ${quoted(source.title)} as it is now`);
  }
  const gone = lost(source.id) - before;
  if (gone > 0) {
    tell(
      null,
      `${many(gone, "highlight")} ${gone === 1 ? "is" : "are"} no longer in the text. The words are still in the list of highlights.`,
    );
  }
}
