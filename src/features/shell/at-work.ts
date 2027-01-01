/**
 * Who is at work in every mode, whichever is on screen. Work goes on when the person turns to
 * something else, so this is the one place that says how it goes and leads there.
 */
import { createEffect, createSignal, on, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { workspace, workspaces } from "../../lib/app-state";
import type { AgentEvent, Origin, ThreadSummary, Workspace } from "../../lib/contracts";
import { call, on as hear } from "../../lib/ipc";
import { shell } from "../conversation/page";
import { stepWords } from "../conversation/steps";
import { spaceOf } from "../spaces/state";
import { buildWork, isInBuild } from "../t3";
import { continueIn, enterProject } from "./between";
import { attempt } from "./data";
import { lookupIn, workState } from "./lookups";
import { showInBuild } from "./navigate";
import { rail, useRail } from "./rail";
import { isWorking, STATE_WORD, type ThreadState, threadState } from "./threads";
import type { ShellActions } from "./types";
import { visit } from "./way-back";
import { isBrowsing } from "./workspaces";

type Opens = Pick<ShellActions, "openWorkspace">;

/** The conversations that belong to a mode and to no project in it. */
export async function looseThreads(): Promise<ThreadSummary[]> {
  const homes = new Set(
    [workspace(), ...workspaces()].flatMap((w) => (w && isBrowsing(w) ? [w.id] : [])),
  );
  const lists = await Promise.all(
    [...homes].map((workspaceId) => call("thread_list", { workspaceId })),
  );
  return lists.flat();
}
const [loose, setLoose] = createStore<{ threads: ThreadSummary[] }>({ threads: [] });

/**
 * Every conversation that could be at work. Everything that shows or counts work asks here, so
 * work that is kept elsewhere only has to be added to this.
 */
export const atWork = (): ThreadSummary[] => [...rail.threads, ...loose.threads, ...buildWork()];

const TOGETHER = 80;
/** Keeps `atWork` right for as long as something shows it. Returns the time, for "5m". */
export function useAtWork(): () => number {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const load = async () => setLoose("threads", reconcile(await looseThreads(), { key: "id" }));
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void load().catch(() => {}), TOGETHER);
  };
  const listening = [
    hear("thread:changed", soon),
    hear("agent:event", (e) => {
      if (e.kind !== "text" && e.kind !== "tool") soon();
    }),
  ];
  createEffect(on([workspace, workspaces], soon));
  onCleanup(() => {
    clearTimeout(timer);
    for (const each of listening) void each.then((stop) => stop());
  });
  return useRail();
}

export interface Background {
  needs: ThreadSummary[];
  running: ThreadSummary[];
  /** Ended without what was asked for. */
  stopped: ThreadSummary[];
  finished: ThreadSummary[];
}

const DISMISSED = "nagi.dismissed";
/** How many are remembered. What was put away longest ago is forgotten first. */
const KEPT = 200;
function remembered(): [string, number][] {
  try {
    const saved = JSON.parse(localStorage.getItem(DISMISSED) ?? "[]");
    return Array.isArray(saved) ? saved.filter(Array.isArray).map(([id, at]) => [id, at]) : [];
  } catch {
    return [];
  }
}
/** What the person put away without opening it, and how far it had got by then. */
const [dismissed, setDismissed] = createSignal<ReadonlyMap<string, number>>(new Map(remembered()));

/** Takes conversations out of the corner. They stay unread, and come back with their next news. */
export function dismiss(threads: readonly ThreadSummary[]): void {
  const next = new Map(dismissed());
  for (const t of threads) {
    next.delete(t.id);
    next.set(t.id, t.activeAt);
  }
  const all = [...next].slice(-KEPT);
  setDismissed(new Map(all));
  try {
    localStorage.setItem(DISMISSED, JSON.stringify(all));
  } catch {
    // It holds until Nagi closes.
  }
}
/** Work that goes on, or that waits for a yes or no, cannot be put away. */
export const canDismiss = (t: ThreadSummary): boolean => {
  const state = workState(t);
  return state !== "approval" && !isWorking(state);
};
const isDismissed = (t: ThreadSummary) => (dismissed().get(t.id) ?? -1) >= t.activeAt;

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
    if (isDismissed(t) && canDismiss(t)) continue;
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

/** The sign that stands for each part of the list, the most pressing first. */
export const SIGN: Record<keyof Background, ThreadState> = {
  needs: "approval",
  running: "working",
  stopped: "failed",
  finished: "done",
};
export const mostPressing = (all: Background) =>
  (Object.keys(SIGN) as (keyof Background)[]).find((key) => all[key].length > 0);

/** The button's few words: the most pressing thing, and only that. */
export function inShort({ needs, running, stopped, finished }: Background): string {
  if (needs.length) return needs.length === 1 ? "1 needs you" : `${needs.length} need you`;
  if (running.length) return `${running.length} running`;
  if (stopped.length) return `${stopped.length} stopped`;
  return finished.length ? `${finished.length} finished` : "All quiet";
}

const threadsIn = (test: (w: Workspace) => boolean): Background => {
  const ids = new Set([workspace(), ...workspaces()].flatMap((w) => (w && test(w) ? [w.id] : [])));
  return background(atWork().filter((t) => ids.has(t.workspaceId)));
};
/** What goes on in one project, or in the tabs without one. */
export const workIn = (workspaceId: string) => threadsIn((w) => w.id === workspaceId);
export const workInMode = (spaceId: string) => threadsIn((w) => spaceOf(w)?.id === spaceId);

/** The last step of everyone at work, such as "Editing index.html", heard while this is used. */
export function useSteps(): (t: ThreadSummary) => string {
  const [steps, setSteps] = createSignal<ReadonlyMap<string, string>>(new Map());
  const take = (e: AgentEvent) => {
    if (e.kind !== "tool" && e.kind !== "state") return;
    const next = new Map(steps());
    if (e.kind === "state") next.delete(e.threadId);
    else {
      const { verb, detail } = stepWords(e, true);
      next.set(e.threadId, detail ? `${verb} ${detail}` : verb);
    }
    setSteps(next);
  };
  const listening = hear("agent:event", take);
  onCleanup(() => void listening.then((stop) => stop()));
  return (t) => {
    const state = threadState(t, null);
    return (state === "working" && steps().get(t.id)) || STATE_WORD[state];
  };
}

const placeOf = (t: ThreadSummary): Origin => t.origin ?? (t.mode === "build" ? "build" : "browse");

/** Goes to a conversation where it belongs. From another project there is a way back. */
export function goTo(t: ThreadSummary, actions: Opens): void {
  if (isInBuild(t.id)) {
    return void attempt("Couldn't open that conversation", () =>
      showInBuild(t.id, () => {
        if (!t.workspaceId) return;
        visit(t.workspaceId);
        return enterProject(t, actions);
      }),
    );
  }
  visit(t.workspaceId);
  const lookup = lookupIn(t.id);
  if (lookup) shell().openHandoff(lookup);
  else void continueIn(t, placeOf(t), actions);
}
