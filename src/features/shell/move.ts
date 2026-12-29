/** Taking a conversation that belongs to no project into one. */
import { createSignal } from "solid-js";
import { saveSession, session, setSession, workspace } from "../../lib/app-state";
import type { ContextAttachment, Thread, Workspace } from "../../lib/contracts";
import { flushAll } from "../../lib/flush";
import { AppError, call } from "../../lib/ipc";
import { elsewhere, isAway } from "../../lib/windows";
import { showToast } from "../../ui";
import { focusComposer, openThread, prepareBuild, threadId } from "../conversation";
import { newBuild } from "../t3";
import { goToBuild, goToLayout } from "./navigate";
import type { ShellActions } from "./types";
import { showPanel } from "./view";
import { isBrowsing } from "./workspaces";

export interface Move {
  threadId: string | null;
  /** Set when the person was on the way to Build. */
  build: { items: ContextAttachment[] } | null;
  /** The conversation stays where it is, and a copy for Build goes instead. */
  copy?: boolean;
}

/** The conversation that waits for a project to be chosen. */
export const [moving, setMoving] = createSignal<Move | null>(null);

/** Only what was said while browsing without a project can move. */
export const canMove = () => isBrowsing(workspace()) && threadId() !== null;

export const askMove = (id: string | null = threadId()) => setMoving({ threadId: id, build: null });
export const askProjectForBuild = (items: ContextAttachment[] = [], id: string | null = null) => {
  // The new Build can begin in a project made for it, so nothing has to be chosen first.
  if (newBuild()) return void import("../handoff/start").then((s) => s.buildFrom(items, id));
  setMoving({ threadId: id, build: { items } });
};
export const askProjectForCopy = (id: string) =>
  setMoving({ threadId: id, build: { items: [] }, copy: true });
/** Null when nothing has been written yet, so only a project is needed. */
export const threadOf = (move: Move) => move.threadId ?? threadId();

/**
 * Moves the conversation, or a copy of it, and follows it. Until the core has done that
 * nothing here changes, so a refusal leaves everything as it was.
 */
export async function moveTo(
  target: Workspace,
  move: Move,
  actions: Pick<ShellActions, "openWorkspace">,
): Promise<void> {
  const from = threadOf(move);
  const items = move.build?.items ?? [];
  await flushAll();
  let went: Thread | null = null;
  if (from && move.copy) {
    went = await call("thread_copy", {
      ...{ threadId: from, origin: "build", workspaceId: target.id },
    });
  } else if (from) {
    went = await call("thread_move", { threadId: from, workspaceId: target.id });
    for (const mode of ["browse", "research", "build"] as const) {
      if (session.talks[mode].threadId === from) setSession("talks", mode, "threadId", null);
    }
    saveSession();
  }
  const did = move.copy ? "copied" : "moved";
  try {
    await actions.openWorkspace(target);
    const task = { kind: "conversation", mode: "build", threadId: went?.id ?? null } as const;
    const there = move.build && !items.length && elsewhere("build", task);
    if (there) return void showToast(`${move.copy ? "Copied" : "Moved"} to ${target.name}`);
    if (move.build && !isAway("build")) goToLayout("build");
    if (went && !items.length) await openThread(went.id);
  } catch {
    throw new AppError(
      did,
      `${went ? `The conversation was ${did}, but ` : ""}${target.name} could not be opened. Open it from the start screen.`,
    );
  }
  if (move.build) {
    if (went && items.length) {
      // The task gets a conversation of its own. The one it comes from waits in its place.
      setSession("talks", went.origin ?? "browse", "threadId", went.id);
      saveSession();
    }
    if (items.length) prepareBuild(items, { fresh: true });
    goToBuild(focusComposer);
  } else {
    if (session.layout !== "build") showPanel("agent");
    focusComposer();
  }
  if (went) showToast(`${move.copy ? "Copied" : "Moved"} to ${target.name}`);
}
