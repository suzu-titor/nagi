/** Taking a conversation that belongs to no project into one. */
import { createSignal } from "solid-js";
import { saveSession, session, setSession, workspace } from "../../lib/app-state";
import type { ContextAttachment, Workspace } from "../../lib/contracts";
import { flushAll } from "../../lib/flush";
import { AppError, call } from "../../lib/ipc";
import { showToast } from "../../ui";
import { focusComposer, openThread, prepareBuild, threadId } from "../conversation";
import { goToBuild } from "./navigate";
import type { ShellActions } from "./types";
import { showPanel } from "./view";
import { isBrowsing } from "./workspaces";

export interface Move {
  threadId: string | null;
  /** Set when the person was on the way to Build. */
  build: { items: ContextAttachment[] } | null;
}

/** The conversation that waits for a project to be chosen. */
export const [moving, setMoving] = createSignal<Move | null>(null);

/** Only what was said while browsing without a project can move. */
export const canMove = () => isBrowsing(workspace()) && threadId() !== null;

export const askMove = (id: string | null = threadId()) => setMoving({ threadId: id, build: null });
export const askProjectForBuild = (items: ContextAttachment[] = []) =>
  setMoving({ threadId: null, build: { items } });
/** Null when nothing has been written yet, so only a project is needed. */
export const threadOf = (move: Move) => move.threadId ?? threadId();

/**
 * Moves the conversation and follows it. Until the core has moved it nothing
 * here changes, so a refusal leaves everything as it was.
 */
export async function moveTo(
  target: Workspace,
  move: Move,
  actions: Pick<ShellActions, "openWorkspace">,
): Promise<void> {
  const id = threadOf(move);
  await flushAll();
  if (id) {
    await call("thread_move", { threadId: id, workspaceId: target.id });
    if (session.threadId === id) {
      setSession("threadId", null);
      saveSession();
    }
  }
  try {
    await actions.openWorkspace(target);
    if (id) await openThread(id);
  } catch {
    throw new AppError(
      "moved",
      `${id ? "The conversation was moved, but " : ""}${target.name} could not be opened. Open it from the start screen.`,
    );
  }
  if (move.build) {
    if (move.build.items.length) prepareBuild(move.build.items);
    goToBuild(focusComposer);
  } else {
    if (session.layout !== "build") showPanel("agent");
    focusComposer();
  }
  if (id) showToast(`Moved to ${target.name}`);
}
