/**
 * Which of Nagi's windows this is, which others there are, and how they speak with each other.
 * Browse, Research and Build are each in exactly one window, and so is every tab.
 */
import { batch, createSignal } from "solid-js";
import type { CategoryId, ViewId } from "../features/settings/state";
import type { Handoff } from "./commands/handoffs";
import type { ExtraWindow } from "./commands/windows";
import type { ContextAttachment, Layout, ThreadDraft } from "./contracts";
import { AppError, call } from "./ipc";

export const MODES: Layout[] = ["browse", "research", "build"];

/** What this window is there for. Null in the main one. */
export const [ownWindow, setOwnWindow] = createSignal<ExtraWindow | null>(null);
/** Every window beside the main one, this one too if it is such a window. */
export const [extraWindows, setExtraWindows] = createSignal<ExtraWindow[]>([]);

export const isMain = () => ownWindow() === null;
/** A window that has nothing but tabs. */
export const tabsOnly = () => ownWindow()?.mode === null;
/** Whether another window has this mode. */
export function isAway(mode: Layout): boolean {
  const own = ownWindow();
  return own ? own.mode !== mode : extraWindows().some((w) => w.mode === mode);
}
/** The modes of this window. */
export const modesHere = () => MODES.filter((m) => !isAway(m));
const alone = () => isMain() && extraWindows().length === 0;
/** What goes to another window is always a copy, and never one of the store's own proxies. */
const copy = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));

/* Something to do in another window ------------------------------------ */

/** Opens the project first, if the other window shows another one. */
export type Task = { workspaceId?: string } & (
  | { kind: "build"; items: ContextAttachment[]; fresh: boolean }
  | { kind: "all-conversations" }
  | { kind: "conversation"; mode: Layout; threadId: string | null }
  | { kind: "preview"; threadId: string | null; runId: string }
  /** The page that was chosen. Without one, whatever is open in the notebook there. */
  | { kind: "notebook"; notebookId: string | null; noteId: string | null }
  | { kind: "new-page" }
  | { kind: "today" }
  | { kind: "research"; researchId: string | null; noteId: string | null }
  | { kind: "page"; url: string }
  /** Asked for in an incognito window, which has no settings of its own. */
  | { kind: "settings"; category?: CategoryId; view?: ViewId }
);

/**
 * True when another window has this mode. It comes to the front then, and does the task.
 * Otherwise there is nothing done, and the mode is here.
 */
export function elsewhere(mode: Layout, task: Task | null = null): boolean {
  if (!isAway(mode)) return false;
  void call("window_hand", { mode, task: copy(task) }).catch(() => {});
  return true;
}

/* Said to all the others ------------------------------------------------ */

/** What of the project may read differently now. */
export type Area = "bookmarks" | "threads" | "notes" | "research" | "projects" | "groups" | "trust";

export type Said =
  | { kind: "stale"; area: Area }
  /** How far a research or a build is. The main window works on them all. */
  | { kind: "handoff"; item: Handoff }
  /** The conversation that can be read there now, and whether that window is in front. */
  | { kind: "sees"; label: string; threadId: string | null; focused: boolean }
  | { kind: "where" }
  /** Whoever has this tab shows it, and comes to the front. */
  | { kind: "show-tab"; id: string }
  /** Something is on its way from window to window, so where it can go has to be known. */
  | { kind: "carrying" }
  /** Asked back into the main window, which shows it when it comes. */
  | { kind: "coming-home"; mode: Layout }
  /** The message being written in a conversation, which may be open in two windows. */
  | { kind: "draft"; threadId: string; draft: ThreadDraft }
  | { kind: "ask"; id: string; work: string; given: unknown[] }
  | { kind: "answer"; id: string; result?: unknown; code?: string; message?: string };

let channel: BroadcastChannel | null = null;
const hearing = new Set<(said: Said) => void>();

/** Hears the other windows from now on. */
export function hear(listen: (said: Said) => void): () => void {
  hearing.add(listen);
  if (!channel) {
    channel = new BroadcastChannel("nagi-windows");
    channel.onmessage = (e: MessageEvent<Said>) => {
      batch(() => {
        for (const each of [...hearing]) each(e.data);
      });
    };
  }
  return () => {
    hearing.delete(listen);
    if (hearing.size || !channel) return;
    channel.close();
    channel = null;
  };
}

export function say(said: Said): void {
  if (!alone()) channel?.postMessage(copy(said));
}

/** Longer than starting anything takes. */
const PATIENCE = 60_000;
/** A build may first set up a copy of its project. Asked twice, it would begin twice. */
const LONGER: Record<string, number> = { startBuild: 330_000 };

/**
 * Has the main window do some work that must go on when this one closes. What goes with it and
 * what comes back are copies.
 */
export function askMain<T>(work: string, ...given: unknown[]): Promise<T> {
  const id = crypto.randomUUID();
  return new Promise<T>((done, fail) => {
    const end = () => {
      stop();
      clearTimeout(late);
    };
    const late = setTimeout(() => {
      end();
      fail(new AppError("internal", "Nagi's main window did not answer. Try again."));
    }, LONGER[work] ?? PATIENCE);
    const stop = hear((said) => {
      if (said.kind !== "answer" || said.id !== id) return;
      end();
      if (said.message !== undefined) fail(new AppError(said.code ?? "internal", said.message));
      else done(said.result as T);
    });
    say({ kind: "ask", id, work, given });
  });
}

/**
 * Saves and closes every other window, so that everything is here again. False when one stays,
 * because it has something that it could not save.
 */
export const comeHome = async (): Promise<boolean> =>
  !isMain() || alone() || (await call("windows_home"));
