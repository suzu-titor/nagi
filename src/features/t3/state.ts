import { createSignal } from "solid-js";
import type {
  T3Attachment,
  T3Draft,
  T3Model,
  T3Start,
  T3Status,
  T3Thread,
} from "../../lib/commands/t3";
import { call, on } from "../../lib/ipc";
import { askMain, isMain } from "../../lib/windows";

const [status, setStatus] = createSignal<T3Status>({ state: "off", message: null });
/** Null until the core has told of them. */
const [threads, setThreads] = createSignal<T3Thread[] | null>(null);
const [viewReady, setViewReady] = createSignal(false);
/** The page takes longer than it ever should. */
const [viewLate, setViewLate] = createSignal(false);
const [here, setHere] = createSignal(false);

/** Live: change by themselves, also while Build is not on screen. */
export { status, viewLate, viewReady };
/** Whether Build is this one. Nagi's earlier Build stays for copies made without it. */
export const newBuild = here;
export const askWhetherHere = async (): Promise<void> => {
  setHere((await call("t3_here").catch(() => false)) === true);
};
export const knownThreads = threads;
const NONE: T3Thread[] = [];
export const listThreads = () => threads() ?? NONE;
export const threadsOf = (workspaceId: string) =>
  listThreads().filter((thread) => thread.workspaceId === workspaceId);
export const isWaiting = (thread: T3Thread) =>
  thread.state === "permission" || thread.state === "question";

/** Follows the service. Returns what ends it. */
export async function attachT3(): Promise<() => void> {
  const ends = await Promise.all([
    on("t3:status", setStatus),
    on("t3:threads", setThreads),
    on("t3:view", (view) => {
      setViewReady(view.ready);
      setViewLate(view.late === true);
    }),
  ]);
  void call("t3_status").then(setStatus, () => {});
  // It may have drawn long before this window was there to hear of it.
  void call("t3_ready").then(
    (ready) => ready && setViewReady(true),
    () => {},
  );
  void call("t3_threads").then(
    (all) => setThreads(all ?? []),
    () => {},
  );
  return () => {
    for (const end of ends) end();
  };
}

/** Comes back once the service answers. Throws with words for the person when it can't. */
export async function ensureRunning(): Promise<void> {
  const now = await call("t3_ensure");
  setStatus(now);
  if (now.state !== "ready") throw new Error(now.message ?? "Build could not start. Try again.");
}

/**
 * Build is about to be opened or asked for something, it seems, so the seconds it needs begin
 * now. What goes wrong is said when it really is.
 */
export function getReady(): void {
  if (here() && status().state === "off") void ensureRunning().catch(() => {});
}

/** The project's id there. It has the project afterwards. Untrusted projects are refused. */
export const projectFor = (workspaceId: string): Promise<string> =>
  call("t3_project", { workspaceId });

export interface StartThread {
  workspaceId: string;
  message: string;
  title?: string;
  attachments?: T3Attachment[];
  model?: T3Model;
  permissions?: T3Start["permissions"];
  place?: T3Start["place"];
  /** False only writes the message into a new conversation, for the person to look at and send. */
  send: boolean;
}

/**
 * Starts a conversation in Build. It works without Build on screen, and nothing changes there.
 * Returns the conversation's id, or null for one that waits to be sent.
 */
export async function startThread(start: StartThread): Promise<string | null> {
  if (!start.send) {
    const draft = { message: start.message, attachments: start.attachments ?? [] };
    await go({ workspaceId: start.workspaceId, draft });
    return null;
  }
  // Changed in anything, it is another request, and not the one that may be there already.
  const same = JSON.stringify(start);
  // The answer to the last time may have been lost, and not the request.
  const request = unanswered.get(same) ?? crypto.randomUUID();
  unanswered.set(same, request);
  const id = await call("t3_start", {
    request,
    workspaceId: start.workspaceId,
    title: start.title ?? null,
    message: start.message,
    attachments: start.attachments ?? [],
    model: start.model ?? null,
    permissions: start.permissions ?? null,
    place: start.place ?? null,
  });
  unanswered.delete(same);
  return id;
}
/** What was asked for without an answer, by what it said. */
const unanswered = new Map<string, string>();

type Place = { threadId?: string; workspaceId?: string; draft?: T3Draft };
let going: Promise<unknown> = Promise.resolve();
let latest = 0;
/**
 * Sends Build somewhere. One at a time and in order, or a slow one would arrive after a later one
 * and undo it. One that was overtaken is left out, unless it brings words along.
 */
function go(place: Place): Promise<null> {
  latest += 1;
  const turn = latest;
  const done = going.then(() =>
    turn === latest || place.draft ? call("t3_go", place) : Promise.resolve(null),
  );
  going = done.catch(() => {});
  return done;
}

/** Stops the agent there. What it has done so far stays, to go on from or to undo. */
export const stopThread = (threadId: string): Promise<null> => call("t3_stop", { threadId });

/**
 * Adds a message to a conversation. While its agent works the message reaches it as one the
 * person sends there would. With `send` false it only goes into the message box, after what
 * the person has begun to write.
 */
export async function addToThread(add: {
  threadId: string;
  message: string;
  attachments?: T3Attachment[];
  send: boolean;
}): Promise<void> {
  const { threadId, message, attachments = [] } = add;
  if (add.send) await call("t3_add", { threadId, message, attachments });
  else await go({ threadId, draft: { message, attachments } });
}

type Page = { threadId: string; path: string };
let pages: ((page: Page) => Promise<unknown>) | null = null;
/** `follow.ts` says how, since it knows the window's tabs. */
export const openPagesWith = (how: typeof pages): void => {
  pages = how;
};
/**
 * Opens a page that a conversation made in a tab of its project, as Build's own button does. The
 * tab is loaded again when a later turn ends. For the main window. Throws with words for the person.
 */
export async function openPageOf(threadId: string, path: string): Promise<void> {
  if (pages) await pages({ threadId, path });
  else if (!isMain()) await askMain("openPageOf", threadId, path);
}

/** Has Build show a conversation. Bringing Build itself on screen is the caller's. */
export const openThread = (threadId: string): Promise<null> => go({ threadId });
/**
 * The project Build was last sent to, so that a look into Browse changes nothing there. Every
 * window reads it, since Build's page goes along from one to another as it is.
 */
const SENT_TO = "nagi.build.project";
const sentTo = (): string | null => localStorage.getItem(SENT_TO);
/** Says once that Build has to follow into a project. It is in this one from now on. */
export function isNewTo(workspaceId: string): boolean {
  const isNew = sentTo() !== workspaceId;
  localStorage.setItem(SENT_TO, workspaceId);
  return isNew;
}
/** It did not get there, so the next look at Build tries again. */
export const notSent = (workspaceId: string): void => {
  if (sentTo() === workspaceId) localStorage.removeItem(SENT_TO);
};
/** For a start of Nagi: Build's page is new then, and in no project. */
export const forgetSent = (): void => localStorage.removeItem(SENT_TO);

/**
 * Has Build show where an assistant is signed in to. Bringing Build on screen is the caller's, who
 * does it first.
 */
export async function openAssistant(provider: string, workspaceId?: string): Promise<void> {
  // Coming to Build must not lead on to a new conversation instead.
  if (workspaceId) isNewTo(workspaceId);
  await call("t3_assistant", { provider });
}

/** Has Build show a new conversation in a project. */
export const newThread = (workspaceId: string): Promise<null> => go({ workspaceId });

/** Has Build show a page of its own settings. Bringing Build on screen is the caller's. */
export async function openBuildSettings(page: string, workspaceId?: string): Promise<void> {
  if (workspaceId) isNewTo(workspaceId);
  await call("t3_settings", { page });
}

/** The sidebar in Build's page, which knows itself whether it is there. */
export const toggleBuildSidebar = (): void => void call("t3_sidebar").catch(() => {});
