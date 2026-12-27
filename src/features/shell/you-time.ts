/**
 * You Time: browsing apart from any work. It has the tabs of browsing without a project, so
 * nothing of a project is on screen, while everything started there goes on in the background.
 */
import { batch, createSignal, onCleanup } from "solid-js";
import { saveSession, session, setSession, workspace, workspaces } from "../../lib/app-state";
import type { AgentEvent, Origin, ThreadSummary, Workspace } from "../../lib/contracts";
import { call, on } from "../../lib/ipc";
import { shell } from "../conversation/page";
import { stepWords } from "../conversation/steps";
import { isInternet } from "../spaces/state";
import { continueIn } from "./between";
import { attempt } from "./data";
import { lookupIn, workState } from "./lookups";
import { isWorking, STATE_WORD, type ThreadState, threadState } from "./threads";
import type { ShellActions } from "./types";

type Opens = Pick<ShellActions, "openWorkspace">;

export const inYouTime = () => session.youTime !== null;
/** The project You Time was started from, as long as it is still there. */
export const cameFrom = (): Workspace | null =>
  workspaces().find((w) => w.id === session.youTime?.from && !isInternet(w)) ?? null;

export const startYouTime = (actions: Opens) =>
  attempt("Couldn't start You Time", async () => {
    const here = workspace();
    if (!here || inYouTime()) return;
    const from = isInternet(here) ? null : here.id;
    if (from) await actions.openWorkspace(await call("workspace_browsing"));
    if (!isInternet(workspace())) return;
    batch(() => setSession({ layout: "browse", youTime: { from } }));
    saveSession();
  });

export function endYouTime(): void {
  if (!inYouTime()) return;
  setSession("youTime", null);
  saveSession();
}

/** Back to the project it was started from, or to browsing as usual without one. */
export const leaveYouTime = (actions: Opens) =>
  attempt("Couldn't go back", async () => {
    const project = cameFrom();
    endYouTime();
    if (project) await actions.openWorkspace(project);
  });

export const toggleYouTime = (actions: Opens) =>
  inYouTime() ? leaveYouTime(actions) : startYouTime(actions);

export interface Background {
  needs: ThreadSummary[];
  running: ThreadSummary[];
  /** Ended without what was asked for. */
  stopped: ThreadSummary[];
  finished: ThreadSummary[];
}

const FINISHED: ThreadState[] = ["review", "done"];
const STOPPED: ThreadState[] = ["failed", "cut"];

/**
 * What goes on elsewhere: what cannot go on without the person, what works, and what ended
 * since they last looked. Work that was read and left for later is not brought up again.
 */
export function background(threads: readonly ThreadSummary[]): Background {
  const all: Background = { needs: [], running: [], stopped: [], finished: [] };
  for (const t of threads) {
    const state = workState(t);
    if (state === "approval" || (state === "question" && t.unread)) all.needs.push(t);
    else if (isWorking(state)) all.running.push(t);
    else if (!t.unread || t.archived) continue;
    else if (STOPPED.includes(state)) all.stopped.push(t);
    else if (FINISHED.includes(state)) all.finished.push(t);
  }
  for (const list of Object.values(all)) {
    list.sort((a: ThreadSummary, b: ThreadSummary) => b.activeAt - a.activeAt);
  }
  return all;
}

/** The button's few words: the most pressing thing, and only that. */
export function inShort({ needs, running, stopped, finished }: Background): string {
  if (needs.length) return needs.length === 1 ? "1 needs you" : `${needs.length} need you`;
  if (running.length) return `${running.length} running`;
  if (stopped.length) return `${stopped.length} stopped`;
  return finished.length ? `${finished.length} finished` : "All quiet";
}

/** The last step of everyone at work, such as "Editing index.html", heard while this is used. */
export function useSteps(): (t: ThreadSummary) => string {
  const [steps, setSteps] = createSignal<ReadonlyMap<string, string>>(new Map());
  const hear = (e: AgentEvent) => {
    if (e.kind !== "tool" && e.kind !== "state") return;
    const next = new Map(steps());
    if (e.kind === "state") next.delete(e.threadId);
    else {
      const { verb, detail } = stepWords(e, true);
      next.set(e.threadId, detail ? `${verb} ${detail}` : verb);
    }
    setSteps(next);
  };
  const listening = on("agent:event", hear);
  onCleanup(() => void listening.then((stop) => stop()));
  return (t) => {
    const state = threadState(t, null);
    return (state === "working" && steps().get(t.id)) || STATE_WORD[state];
  };
}

const placeOf = (t: ThreadSummary): Origin => t.origin ?? (t.mode === "build" ? "build" : "browse");

/** Goes to a conversation where it belongs, which ends You Time. */
export function goTo(t: ThreadSummary, actions: Opens): void {
  const lookup = lookupIn(t.id);
  if (lookup) shell().openHandoff(lookup);
  else void continueIn(t, placeOf(t), actions);
}
