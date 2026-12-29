import { createSignal } from "solid-js";
import type { T3Attachment, T3Model, T3Start, T3Status, T3Thread } from "../../lib/commands/t3";
import { call, on } from "../../lib/ipc";

const [status, setStatus] = createSignal<T3Status>({ state: "off", message: null });
const [threads, setThreads] = createSignal<T3Thread[]>([]);
const [viewReady, setViewReady] = createSignal(false);
const [here, setHere] = createSignal(false);

/** Live: change by themselves, also while Build is not on screen. */
export { status, viewReady };
/** Whether Build is this one. Nagi's earlier Build stays for copies made without it. */
export const newBuild = here;
export const askWhetherHere = async (): Promise<void> => {
  setHere((await call("t3_here").catch(() => false)) === true);
};
export const listThreads = threads;
export const threadsOf = (workspaceId: string) =>
  threads().filter((thread) => thread.workspaceId === workspaceId);
export const isWaiting = (thread: T3Thread) =>
  thread.state === "permission" || thread.state === "question";

/** Follows the service. Returns what ends it. */
export async function attachT3(): Promise<() => void> {
  const ends = await Promise.all([
    on("t3:status", setStatus),
    on("t3:threads", setThreads),
    on("t3:view", (view) => setViewReady(view.ready)),
  ]);
  void call("t3_status").then(setStatus, () => {});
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

/** Starts it ahead of a build that is likely to come, so that nobody waits for it then. */
export function warmUp(): void {
  // What goes wrong is said when the build is really started.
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
    await call("t3_go", { workspaceId: start.workspaceId, draft });
    return null;
  }
  return call("t3_start", {
    workspaceId: start.workspaceId,
    title: start.title ?? null,
    message: start.message,
    attachments: start.attachments ?? [],
    model: start.model ?? null,
    permissions: start.permissions ?? null,
    place: start.place ?? null,
  });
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
  else await call("t3_go", { threadId, draft: { message, attachments } });
}

/** Has Build show a conversation. Bringing Build itself on screen is the caller's. */
export const openThread = (threadId: string): Promise<null> => call("t3_go", { threadId });
/** Has Build show a new conversation in a project. */
export const newThread = (workspaceId: string): Promise<null> => call("t3_go", { workspaceId });
