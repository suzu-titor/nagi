import { batch, on as changes, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { saveSession, session, setSession, setWorkspaces, workspaces } from "../../lib/app-state";
import type { ProjectDefaults, ProjectLook, ThreadGroup } from "../../lib/commands/threads";
import type { Layout, TalkFilter, ThreadSummary, Workspace } from "../../lib/contracts";
import { AppError, call, on } from "../../lib/ipc";
import { showToast } from "../../ui";
import { conversation, refreshList, threadId } from "../conversation";
import { setProjectDefaults } from "../conversation/project-defaults";
import { takeIn } from "../spaces/state";
import { isWaiting, listThreads, newBuild } from "../t3/state";
import { attempt } from "./data";
import { needsYou, threadState } from "./threads";
import { isBrowsing } from "./workspaces";

/** Several things change at once when a run starts or ends, so they share one reload. */
const TOGETHER = 80;
const MINUTE = 60_000;
const SECOND = 1_000;
const MAX_TIMER_HOP = 60 * MINUTE;
const UNDO_WINDOW_MS = 5_000;
const LOGO_SIZE = 96;
const GROUPED_KEY = "nagi.build.railGrouped";

/** Every project and its conversations, whichever project is open. */
export const [rail, setRail] = createStore<{
  looks: ProjectLook[];
  threads: ThreadSummary[];
  groups: ThreadGroup[];
  ready: boolean;
}>({ looks: [], threads: [], groups: [], ready: false });

/** The order projects had when Nagi opened. A list that jumps after each click is hard to use. */
const [order, setOrder] = createSignal<string[]>([]);

function readGrouped(): boolean {
  try {
    return localStorage.getItem(GROUPED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Flat list by default (like T3); grouping by project stays available as an option. */
const [grouped, setGroupedRaw] = createSignal<boolean>(readGrouped());
export const railGrouped = grouped;
export function setRailGrouped(next: boolean): void {
  setGroupedRaw(next);
  try {
    localStorage.setItem(GROUPED_KEY, next ? "1" : "0");
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

/** Project filter: empty means all projects. */
const [scopedProjects, setScopedProjects] = createSignal<ReadonlySet<string>>(new Set());
export const projectScope = scopedProjects;
export function setProjectScope(ids: Iterable<string>): void {
  setScopedProjects(new Set(ids));
}
export function toggleProjectScope(id: string): void {
  setScopedProjects((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
}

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
        setProjectDefaults(Object.fromEntries(now.projects.map((p) => [p.workspaceId, p])));
        setRail("threads", reconcile(now.threads, { key: "id" }));
        setRail("groups", reconcile(now.groups ?? [], { key: "id" }));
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

/** Ticks every second only while at least one visible conversation is working. */
export function useSecondTick(active: () => boolean): () => number {
  const [tick, setTick] = createSignal(Date.now());
  createEffect(() => {
    if (!active()) return;
    setTick(Date.now());
    const id = setInterval(() => setTick(Date.now()), SECOND);
    onCleanup(() => clearInterval(id));
  });
  return tick;
}

/**
 * Schedules a single timer for the earliest upcoming snooze wake time, waking
 * snoozed conversations automatically without polling.
 */
export function useSnoozeWake(threads: () => ThreadSummary[]): void {
  createEffect(() => {
    const nowMs = Date.now();
    let soonest: number | null = null;
    for (const t of threads()) {
      const until = t.snoozedUntil;
      if (until == null || until <= 0) continue;
      if (until <= nowMs) {
        soonest = nowMs;
        break;
      }
      if (soonest === null || until < soonest) soonest = until;
    }
    if (soonest === null) return;
    const delay = Math.min(MAX_TIMER_HOP, Math.max(50, soonest - nowMs + 50));
    const timer = setTimeout(() => {
      void refreshAll().catch(() => {});
    }, delay);
    onCleanup(() => clearTimeout(timer));
  });
}

/* 5-second undo stack for Ctrl+Z and undo toasts ---------------------- */

interface UndoEntry {
  expiresAt: number;
  run: () => void | Promise<void>;
}

const [undoEntry, setUndoEntry] = createSignal<UndoEntry | null>(null);
let undoTimer: ReturnType<typeof setTimeout> | undefined;

export function clearUndo(): void {
  clearTimeout(undoTimer);
  undoTimer = undefined;
  setUndoEntry(null);
}

/** Records an undoable rail action for 5 seconds and shows its toast. */
export function pushUndo(message: string, undo: () => void | Promise<void>): void {
  clearTimeout(undoTimer);
  const entry: UndoEntry = { expiresAt: Date.now() + UNDO_WINDOW_MS, run: undo };
  setUndoEntry(entry);
  undoTimer = setTimeout(() => {
    if (undoEntry() === entry) setUndoEntry(null);
  }, UNDO_WINDOW_MS);
  showToast(message, {
    action: {
      label: "Undo",
      run: () => {
        if (undoEntry() === entry) clearUndo();
        void undo();
      },
    },
  });
}

/** Runs the latest undo entry if still within the 5-second window. */
export function runUndo(): boolean {
  const entry = undoEntry();
  if (!entry || Date.now() > entry.expiresAt) {
    clearUndo();
    return false;
  }
  clearUndo();
  void entry.run();
  return true;
}

export const hasUndo = () => {
  const entry = undoEntry();
  return entry !== null && Date.now() <= entry.expiresAt;
};

/* Background Git clones ----------------------------------------------- */

export interface CloneJob {
  id: string;
  url: string;
  parentPath: string;
  name: string;
  firstMessage?: string;
  status: "cloning" | "failed";
  error?: string;
}

const [cloneJobs, setCloneJobs] = createSignal<CloneJob[]>([]);
export const clones = cloneJobs;

function deriveRepoName(url: string, explicit?: string): string {
  const clean = explicit?.trim();
  if (clean) return clean;
  const last = url.trim().replace(/\/+$/, "").split(/[/:]/).pop() ?? "repository";
  return last.replace(/\.git$/, "") || "repository";
}

export function startClone(
  url: string,
  parentPath: string,
  name: string | undefined,
  onReady?: (workspace: Workspace, firstMessage?: string) => void,
  firstMessage?: string,
): void {
  const jobId = `clone-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const label = deriveRepoName(url, name);
  const job: CloneJob = {
    id: jobId,
    url,
    parentPath,
    name: label,
    firstMessage: firstMessage?.trim() || undefined,
    status: "cloning",
  };
  setCloneJobs((all) => [job, ...all]);
  void (async () => {
    try {
      const before = workspaces();
      const opened = await call("project_clone", {
        url,
        parentPath,
        name: name?.trim() || null,
      });
      const draftMsg = cloneJobs().find((c) => c.id === jobId)?.firstMessage;
      setCloneJobs((all) => all.filter((c) => c.id !== jobId));
      await takeIn(opened, before);
      setWorkspaces(await call("workspace_list"));
      await refreshRail();
      showToast(`Cloned “${opened.name}”`);
      onReady?.(opened, draftMsg);
    } catch (cause) {
      const reason = cause instanceof AppError ? cause.message : "Could not clone repository.";
      setCloneJobs((all) =>
        all.map((c) => (c.id === jobId ? { ...c, status: "failed", error: reason } : c)),
      );
    }
  })();
}

export function setCloneMessage(jobId: string, text: string): void {
  setCloneJobs((all) =>
    all.map((c) => (c.id === jobId ? { ...c, firstMessage: text.trim() || undefined } : c)),
  );
}

export function dismissClone(jobId: string): void {
  setCloneJobs((all) => all.filter((c) => c.id !== jobId));
}

export function retryClone(
  jobId: string,
  onReady?: (workspace: Workspace, firstMessage?: string) => void,
): void {
  const job = cloneJobs().find((c) => c.id === jobId);
  if (!job) return;
  dismissClone(jobId);
  startClone(job.url, job.parentPath, job.name, onReady, job.firstMessage);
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
    if (t.origin === "build" && newBuild()) continue;
    if (needsYou(threadState(t, conversation.open))) waiting[t.origin] = "Needs you";
  }
  if (newBuild() && session.layout !== "build" && listThreads().some(isWaiting)) {
    waiting.build = "Needs you";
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

export async function saveProjectDefaults(
  workspaceId: string,
  defaults: ProjectDefaults,
): Promise<boolean> {
  const saved = await attempt("Couldn't save project settings", async () => {
    await call("project_set_settings", { workspaceId, defaults });
    await refreshRail();
    return true;
  });
  return saved === true;
}

export async function createProjectFolder(
  parentPath: string,
  name: string,
): Promise<Workspace | undefined> {
  return attempt("Couldn't create the project", async () => {
    const before = workspaces();
    const created = await call("project_create", { parentPath, name });
    await takeIn(created, before);
    setWorkspaces(await call("workspace_list"));
    await refreshRail();
    return created;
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

export async function setProjectIcon(project: Workspace, icon: string | null): Promise<void> {
  await attempt(`Couldn't change the icon of ${project.name}`, async () => {
    if (icon && lookOf(project.id)?.logo) {
      await call("project_set_logo", { workspaceId: project.id, png: null });
    }
    await call("project_set_icon", { workspaceId: project.id, icon });
    await refreshRail();
  });
}

export async function createGroup(name: string, icon: string): Promise<ThreadGroup | undefined> {
  return attempt("Couldn't create that group", async () => {
    const created = await call("thread_group_create", { name, icon });
    await refreshRail();
    return created;
  });
}

export async function updateGroup(
  groupId: string,
  patch: { name?: string | null; icon?: string | null; collapsed?: boolean | null },
): Promise<void> {
  await attempt("Couldn't update that group", async () => {
    await call("thread_group_update", { groupId, ...patch });
    await refreshRail();
  });
}

export async function deleteGroup(groupId: string): Promise<void> {
  await attempt("Couldn't remove that group", async () => {
    await call("thread_group_delete", { groupId });
    await refreshAll();
  });
}

export async function assignThreadGroup(
  threadIds: string[],
  groupId: string | null,
): Promise<void> {
  await attempt("Couldn't move to that group", async () => {
    await Promise.all(threadIds.map((id) => call("thread_set_group", { threadId: id, groupId })));
    await refreshAll();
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
