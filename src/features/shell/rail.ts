import { batch, on as changes, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { saveSession, session, setSession, workspaces } from "../../lib/app-state";
import type { ProjectLook } from "../../lib/commands/threads";
import type { Layout, TalkFilter, ThreadSummary, Workspace } from "../../lib/contracts";
import { call, on } from "../../lib/ipc";
import { conversation, refreshList, threadId } from "../conversation";
import { attempt } from "./data";
import { needsYou, threadState } from "./threads";
import { isBrowsing } from "./workspaces";

/** Several things change at once when a run starts or ends, so they share one reload. */
const TOGETHER = 80;
const MINUTE = 60_000;
const LOGO_SIZE = 96;

/** Every project and its conversations, whichever project is open. */
export const [rail, setRail] = createStore<{
  looks: ProjectLook[];
  threads: ThreadSummary[];
  ready: boolean;
}>({ looks: [], threads: [], ready: false });

/** The order projects had when Nagi opened. A list that jumps after each click is hard to use. */
const [order, setOrder] = createSignal<string[]>([]);

let running: Promise<void> | null = null;
let again = false;
/** Loads everything in one request. Asking while one is under way leads to one more. */
export function refreshRail(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      const now = await call("rail_load");
      const known = new Set(order());
      const added = now.projects.map((p) => p.workspaceId).filter((id) => !known.has(id));
      batch(() => {
        setOrder([...added, ...order()]);
        setRail("looks", reconcile(now.projects, { key: "workspaceId" }));
        setRail("threads", reconcile(now.threads, { key: "id" }));
        setRail("ready", true);
      });
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

/** After the person changed something here, so that every list shows it at once. */
export const refreshAll = () => Promise.all([refreshRail(), refreshList()]);

export const lookOf = (id: string) => rail.looks.find((l) => l.workspaceId === id);

/** Projects with a folder, in an order that stays put while Nagi is open. */
export function railProjects(): Workspace[] {
  const place = (w: Workspace) => {
    const at = order().indexOf(w.id);
    return at < 0 ? order().length : at;
  };
  return workspaces()
    .filter((w) => !isBrowsing(w))
    .sort((a, b) => place(a) - place(b));
}

/** Keeps the list right while it is on screen. Returns the time, for "5m". */
export function useRail(): () => number {
  const [now, setNow] = createSignal(Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      setNow(Date.now());
      void refreshRail().catch(() => {});
    }, TOGETHER);
  };
  const stops: (() => void)[] = [];
  let gone = false;
  const listen = (stop: () => void) => (gone ? stop() : stops.push(stop));
  onMount(() => {
    void on("thread:changed", soon).then(listen);
    void on("agent:event", (e) => {
      if (e.kind !== "text" && e.kind !== "tool") soon();
    }).then(listen);
  });
  // A folder can be on another branch when the person comes back from another app.
  addEventListener("focus", soon);
  const tick = setInterval(() => setNow(Date.now()), MINUTE);
  onCleanup(() => {
    gone = true;
    for (const stop of stops) stop();
    removeEventListener("focus", soon);
    clearInterval(tick);
    clearTimeout(timer);
  });
  createEffect(
    // What a conversation left behind, such as an answered question, is only in the list.
    changes([threadId, workspaces], () => {
      void refreshAll().catch(() => {});
    }),
  );
  return now;
}

/** "All conversations" shows them once. The filter the person chose is still there afterwards. */
const [passing, setPassing] = createSignal<TalkFilter | null>(null);
export const railFilter = (): TalkFilter => passing() ?? session.talks.build.filter;
export function chooseFilter(filter: TalkFilter): void {
  setPassing(null);
  setSession("talks", "build", "filter", filter);
  saveSession();
}
export const passAll = () => setPassing("all");
export const endPassing = () => setPassing(null);

/**
 * The modes in which a conversation of this project waits for the person, apart from the one
 * they are in. The one on screen says so itself.
 */
export function waitingModes(): Partial<Record<Layout, string>> {
  const waiting: Partial<Record<Layout, string>> = {};
  for (const t of conversation.list) {
    if (!t.origin || t.origin === session.layout || t.id === threadId()) continue;
    if (needsYou(threadState(t, conversation.open))) waiting[t.origin] = "Needs you";
  }
  return waiting;
}

/** Which conversations have these words in them, asked for when the typing rests. */
export function useWritten(search: () => string): () => ReadonlySet<string> {
  const [written, setWritten] = createSignal<ReadonlySet<string>>(new Set());
  createEffect(() => {
    const query = search().trim();
    setWritten(new Set<string>());
    if (query.length < 2) return;
    let current = true;
    const timer = setTimeout(async () => {
      const found = await call("thread_find", { query }).catch(() => null);
      if (current && found) setWritten(new Set(found));
    }, 150);
    onCleanup(() => {
      current = false;
      clearTimeout(timer);
    });
  });
  return written;
}

/** The summary of the open conversation, from the list of its own project. */
export const openSummary = () => conversation.list.find((t) => t.id === threadId());

export function fold(id: string, folded: boolean): void {
  setRail("looks", (l) => l.workspaceId === id, "folded", folded);
  void attempt("Couldn't remember that", async () => {
    try {
      await call("project_fold", { workspaceId: id, folded });
    } catch (e) {
      setRail("looks", (l) => l.workspaceId === id, "folded", !folded);
      throw e;
    }
  });
}

/** Draws the middle of any picture on a small square, so nothing large is ever kept. */
async function smallSquare(file: Blob): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const picture = new Image();
    picture.src = url;
    await picture.decode();
    // A drawing without a size of its own reports none.
    const width = picture.naturalWidth || LOGO_SIZE;
    const height = picture.naturalHeight || LOGO_SIZE;
    const side = Math.min(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = LOGO_SIZE;
    canvas.height = LOGO_SIZE;
    const paper = canvas.getContext("2d");
    if (!paper) throw new Error("No canvas");
    paper.imageSmoothingQuality = "high";
    const from = [(width - side) / 2, (height - side) / 2, side, side] as const;
    paper.drawImage(picture, ...from, 0, 0, LOGO_SIZE, LOGO_SIZE);
    return canvas.toDataURL("image/png").split(",")[1] ?? "";
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function setLogo(project: Workspace, file: Blob | null): Promise<void> {
  await attempt(`Couldn't change the picture of ${project.name}`, async () => {
    const png = file && (await smallSquare(file).catch(() => ""));
    await call("project_set_logo", { workspaceId: project.id, png });
    await refreshRail();
  });
}

/** Asks for a picture with the system's own window. */
export function chooseLogo(project: Workspace): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/x-icon";
  input.onchange = () => {
    const file = input.files?.[0];
    if (file) void setLogo(project, file);
  };
  input.click();
}
