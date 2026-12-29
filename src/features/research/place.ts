/** Where the person is in Research, and what comes along when they go somewhere. */
import { createEffect, createRoot, createSignal, on, onCleanup } from "solid-js";
import { saveSession, session, setSession, workspace } from "../../lib/app-state";
import type { Place, Research } from "../../lib/commands/research";
import type { ResearchPlace } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { elsewhere, isAway } from "../../lib/windows";
import { conversation, newThread, openThread } from "../conversation";
import { leaveProject, loadNotebooks, notebooks, openPage } from "../notebook/pages";
import { closePanels, setNarrowPane } from "../shell/view";
import {
  all,
  attempt,
  chooseNone,
  clearAll,
  clearSources,
  current,
  listed,
  loadAll,
  loaded,
  loadSources,
  refresh,
  setAll,
  sourceOf,
} from "./state";

/** Words in a source that the reader should bring into view. */
export interface Spot {
  sourceId: string;
  place: Place;
  /** The highlight there, if it is one. Other words are marked for a moment. */
  highlightId?: string;
}
export const [spot, setSpot] = createSignal<Spot | null>(null);

function go(place: Partial<ResearchPlace>): void {
  const { id = null } = { ...session.research, ...place };
  const there = { kind: "research", researchId: id, noteId: null } as const;
  if (elsewhere("research", { ...there, workspaceId: workspace()?.id })) return;
  setSession("research", place);
  setSession({ layout: "research", notebookFull: false });
  setNarrowPane("document");
  saveSession();
}

/** The workspace where the person explicitly stepped back to the Bag (even with 1 notebook). */
export const [bagChosen, setBagChosen] = createSignal<string | null>(null);

/** What the home shows in place of itself: every source, or what was starred. */
export const [shelf, setShelf] = createSignal<"sources" | "favorites" | null>(null);
export function showShelf(what: "sources" | "favorites" | null): void {
  // First of all, so that a notebook covering the home goes back into it and is no side panel.
  if (session.research.id === null) closePanels();
  setShelf(what);
  setSpot(null);
  chooseNone();
  go({ id: null, view: "desk", sourceId: null, beside: [], list: "sources" });
  closePanels();
  refresh();
}
export const goHome = () => showShelf(null);

/** Returns to the project's Bag, staying there even if the project has only one notebook. */
export function openBag(): void {
  const id = workspace()?.id ?? null;
  setBagChosen(id);
  openPage(null, null);
  showShelf(null);
}
/** The start of the open research. */
export const openStart = () => go({ view: "desk" });

export function openSource(sourceId: string, at: Omit<Spot, "sourceId"> | null = null): void {
  setSpot(at && { sourceId, ...at });
  go({ view: "reader", sourceId });
}
export const openCompare = (beside: string[]) =>
  go({ view: "compare", beside: beside.slice(0, 3) });

export function showList(list: ResearchPlace["list"]): void {
  setSession("research", "list", list);
  saveSession();
}

/** A conversation that began after this belongs to the research that is open. */
let since = Date.now();

const isGone = (cause: unknown) => cause instanceof AppError && cause.code === "not_found";

async function bringNotebook(research: Research): Promise<void> {
  const { id, workspaceId } = research;
  let { notebookId } = research;
  if (!notebookId) {
    notebookId = (await call("research_notebook", { workspaceId, id })).id;
    setAll((r) => r.id === id, { notebookId });
  }
  if (!notebooks.some((b) => b.id === notebookId)) await loadNotebooks(workspaceId);
  if (workspace()?.id !== workspaceId || session.research.id !== id) return;
  if (session.openNotebookId !== notebookId) openPage(notebookId, null);
}

async function bringConversation({ threadId }: Research): Promise<void> {
  const open = conversation.open?.thread.id ?? null;
  if (threadId === open) return;
  if (!threadId) return newThread();
  try {
    await openThread(threadId, { keep: true });
  } catch (cause) {
    if (!isGone(cause)) throw cause;
    await newThread();
  }
}

/** Opens a research with its notebook and its conversation. */
export async function openResearch(id: string, then: Partial<ResearchPlace> = {}): Promise<void> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return;
  since = Date.now();
  setSpot(null);
  chooseNone();
  go({ view: "desk", sourceId: null, beside: [], list: "sources", ...then, id });
  if (isAway("research")) return;
  await attempt("This research could not be opened.", async () => {
    const research = await call("research_open", { workspaceId, id });
    if (workspace()?.id !== workspaceId) return;
    setAll((r) => r.id === id, research);
    if (session.research.id !== id) return;
    await Promise.all([bringNotebook(research), bringConversation(research)]);
  });
}

function follow(): void {
  createEffect(
    on(
      () => workspace()?.id,
      (id) => {
        if (listed() && listed() !== id) {
          clearAll();
          chooseNone();
          setSpot(null);
          setShelf(null);
          setBagChosen(null);
          since = Date.now();
        }
        if (!id) {
          leaveProject("");
          return;
        }
        void attempt("Your research could not be loaded.", loadAll);
        void loadNotebooks(id).catch(() => {});
      },
    ),
  );
  createEffect(
    on([() => session.research.id, listed], ([id, project]) => {
      if (!project || project !== workspace()?.id || isAway("research")) return;
      if (!id) return void (loaded() && clearSources());
      // It was deleted, so the home is the place to be.
      if (!all.some((r) => r.id === id)) return goHome();
      void attempt("The sources could not be loaded.", () => loadSources(id));
    }),
  );
  createEffect(() => {
    const { view, sourceId, beside } = session.research;
    if (!loaded() || loaded() !== session.research.id || isAway("research")) return;
    if (view === "reader" && !sourceOf(sourceId)) openStart();
    if (view !== "compare") return;
    const left = beside.filter((id) => sourceOf(id));
    if (left.length < 2) openStart();
    else if (left.length < beside.length) go({ beside: left });
  });
  createEffect(() => {
    const thread = conversation.open?.thread;
    const research = current();
    if (!thread || !research || session.layout !== "research" || thread.parentThreadId) return;
    if (research.threadId === thread.id || thread.createdAt < since) return;
    // One from Browse or Build is only being read here.
    if (thread.origin !== "research") return;
    const { id, workspaceId } = research;
    if (thread.workspaceId !== workspaceId) return;
    setAll((r) => r.id === id, { threadId: thread.id });
    // The conversation is there either way. Only opening it from here would be lost.
    void call("research_set_thread", { workspaceId, id, threadId: thread.id }).catch(() => {});
  });
}

let users = 0;
let stop = () => {};
/** Keeps the lists in step while any part of Research is on screen. */
export function useResearch(): void {
  users += 1;
  if (users === 1) {
    createRoot((dispose) => {
      stop = dispose;
      follow();
    });
  }
  onCleanup(() => {
    users -= 1;
    if (users === 0) stop();
  });
}
