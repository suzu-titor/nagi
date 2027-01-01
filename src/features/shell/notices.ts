/**
 * Says so when a conversation that is not on screen finishes, fails or needs the person:
 * quietly in the toolbar, and through Windows as well while Nagi is behind other windows.
 */
import { createEffect, createSignal, onCleanup } from "solid-js";
import { session, settings, workspace, workspaces } from "../../lib/app-state";
import type { AgentEvent, Layout, ThreadSummary } from "../../lib/contracts";
import { call, on } from "../../lib/ipc";
import { elsewhere } from "../../lib/windows";
import { dismissKey, showToast } from "../../ui";
import { conversationInSight, focusComposer, openThread } from "../conversation";
import { isLookingUp } from "../conversation/lookup";
import { shell } from "../conversation/page";
import { handoffs } from "../handoff/state";
import { closeSettings, settingsOpen } from "../settings/state";
import { spaceHere, spaceOf } from "../spaces/state";
import { nagiInFront, seenElsewhere } from "../windows/sight";
import { looseThreads } from "./at-work";
import { attempt } from "./data";
import { lookupIn, workState } from "./lookups";
import { goToBuild } from "./navigate";
import { comesToCorner } from "./requests";
import { isWorking, STATE_WORD, type ThreadState } from "./threads";
import type { ShellActions } from "./types";
import { showPanel, showTalk } from "./view";
import { visit } from "./way-back";

export interface Notice {
  thread: ThreadSummary;
  state: ThreadState;
}

/** The first is what "Open" goes to when there are several. */
const PRESSING: ThreadState[] = ["approval", "question", "failed", "cut", "review", "done"];

export const byPressing = (all: readonly Notice[]): Notice[] =>
  [...all].sort((a, b) => PRESSING.indexOf(a.state) - PRESSING.indexOf(b.state));

/** Where a conversation is opened when that is in another window. */
export const homeOf = ({ mode, origin }: Pick<ThreadSummary, "mode" | "origin">): Layout =>
  mode === "build" ? "build" : (origin ?? "browse");

/** One line for one conversation, and one line for any number of them. */
export function wording(all: readonly Notice[]): string {
  const [only] = all;
  if (all.length === 1 && only) return `${STATE_WORD[only.state]}: ${only.thread.title}`;
  const finished = all.every((n) => n.state === "done");
  return `${all.length} conversations ${finished ? "finished" : "finished or need you"}`;
}

/**
 * What is worth saying after `ended` came to an end. A conversation that still works waits in
 * `ended`, as one does whose helpers have not finished. `asking` is who waited for permission
 * already, so that each is said once. Helpers are never in the list: their lead asks for them.
 */
export function newsOf(
  threads: readonly ThreadSummary[],
  ended: Set<string>,
  asking: Set<string>,
): Notice[] {
  const known = new Set(threads.map((t) => t.id));
  for (const id of ended) if (!known.has(id)) ended.delete(id);
  return threads.flatMap((thread): Notice[] => {
    const state = workState(thread);
    const asked = asking.has(thread.id);
    if (state === "approval") {
      asking.add(thread.id);
      return asked ? [] : [{ thread, state }];
    }
    asking.delete(thread.id);
    if (!ended.has(thread.id) || isWorking(state)) return [];
    ended.delete(thread.id);
    return PRESSING.includes(state) ? [{ thread, state }] : [];
  });
}

/** Everything a run ending or a question changes is saved by then. */
const TOGETHER = 200;
const worthALook = (e: AgentEvent) =>
  e.kind === "approval" ||
  e.kind === "answered" ||
  (e.kind === "state" && ["done", "failed", "interrupted"].includes(e.state));

/** The conversations of every project, and those outside of one. */
async function everyThread(): Promise<ThreadSummary[]> {
  const [projects, loose] = await Promise.all([call("rail_load"), looseThreads()]);
  return [...projects.threads, ...loose];
}
const placeOf = (t: ThreadSummary) => workspaces().find((w) => w.id === t.workspaceId);
/** In another mode the person is at something else, so the corner is enough. */
const inThisMode = (t: ThreadSummary) => {
  const there = spaceOf(placeOf(t));
  return !there || !workspace() || there.id === spaceHere()?.id;
};

export function useNotices(actions: Pick<ShellActions, "openWorkspace">): void {
  const ended = new Set<string>();
  const asking = new Set<string>();
  /** What the notice on screen speaks of, the newest state of each. */
  let said = new Map<string, Notice>();
  let still = () => false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** The start of a research says how it went, so its conversation need not be open there. */
  const researchInSight = (id: string) => {
    const { layout, research } = session;
    if (layout !== "research" || research.view !== "desk" || !research.id) return false;
    return lookupIn(id)?.researchId === research.id;
  };
  /** The card in the conversation it was asked for in shows what it found. */
  const cardInSight = (id: string) => {
    const asked = lookupIn(id)?.fromThreadId;
    return !!asked && conversationInSight(asked);
  };
  const inSight = (id: string) =>
    seenElsewhere(id) ||
    (!settingsOpen() && (conversationInSight(id) || researchInSight(id) || cardInSight(id)));
  // Someone who went there without the button has no use for it any more.
  const [spoken, setSpoken] = createSignal<string[]>([]);
  createEffect(() => {
    if (!spoken().length || !spoken().every(inSight) || !nagiInFront()) return;
    setSpoken([]);
    if (still()) dismissKey("conversations");
  });

  const open = ({ thread }: Notice) =>
    attempt("Couldn't open that conversation", async () => {
      closeSettings();
      const lookup = lookupIn(thread.id);
      if (lookup) return shell().openHandoff(lookup);
      const { id: threadId, workspaceId } = thread;
      const mode = homeOf(thread);
      if (elsewhere(mode, { kind: "conversation", mode, threadId, workspaceId })) return;
      if (workspace()?.id !== thread.workspaceId) {
        const target = placeOf(thread) ?? (await call("workspace_browsing"));
        visit(target.id);
        await actions.openWorkspace(target);
      }
      await openThread(thread.id);
      if (session.layout === "build") showTalk();
      else if (thread.mode === "build") return goToBuild(focusComposer);
      else showPanel("agent");
      focusComposer();
    });

  /** Opens the most pressing one. What is left is still worth saying. */
  const openFirst = () => {
    const [first, ...rest] = byPressing([...said.values()]);
    said = new Map(rest.map((n) => [n.thread.id, n]));
    if (!first) return;
    void open(first).then(() => rest.length > 0 && say());
  };

  const say = () => {
    still = showToast(wording([...said.values()]), {
      key: "conversations",
      action: { label: "Open", run: openFirst },
      hold: () => !nagiInFront(),
    });
    setSpoken([...said.keys()]);
  };

  const sayThroughWindows = async (news: readonly Notice[]) => {
    if (Notification.permission !== "granted") await Notification.requestPermission();
    // One with the same tag takes the place of the last.
    // Nagi has a sound of its own for requests, and one is enough.
    const silent = news.some((n) => n.state === "approval") && settings()?.ai.sound === true;
    const about = { body: wording(news), tag: "conversations", silent };
    const shown = new Notification("Nagi", about);
    shown.onclick = () => {
      shown.close();
      void call("app_to_front").catch(() => {});
      const [first] = byPressing(news);
      if (first) void open(first);
    };
  };

  const look = async () => {
    // It is about to be asked again with what Nagi finds, and that is its end.
    for (const id of ended) if (isLookingUp(id)) ended.delete(id);
    const news = newsOf(await everyThread(), ended, asking);
    if (!settings()?.ai.notices) return;
    const away = !nagiInFront();
    const unseen = news.filter((n) => !inSight(n.thread.id));
    if (!still()) said = new Map();
    for (const n of unseen) said.set(n.thread.id, n);
    for (const id of said.keys()) if (inSight(id)) said.delete(id);
    // A request comes to the corner by itself, where it can be answered.
    for (const n of said.values()) {
      if (n.state === "approval" && comesToCorner()) said.delete(n.thread.id);
    }
    for (const { thread } of said.values()) if (!inThisMode(thread)) said.delete(thread.id);
    if (said.size > 0 && unseen.length > 0) say();
    if (away && news.length > 0) {
      const all = new Map([...said, ...news.map((n) => [n.thread.id, n] as const)]);
      await sayThroughWindows([...all.values()]);
    }
  };

  const lookSoon = () => {
    // The last of several has the say, so that they become one notice.
    clearTimeout(timer);
    timer = setTimeout(() => void look().catch(() => {}), TOGETHER);
  };
  const listening = on("agent:event", (e) => {
    if (!worthALook(e)) return;
    if (e.kind === "state") ended.add(e.threadId);
    lookSoon();
  });
  // A research ends some time after its last reply, or without one.
  createEffect((before: string[]) => {
    const working = handoffs.filter((h) => h.kind === "research" && h.state === "working");
    const now = working.flatMap((h) => h.threadId ?? []);
    const over = before.filter((id) => !now.includes(id));
    for (const id of over) ended.add(id);
    if (over.length) lookSoon();
    return now;
  }, []);
  onCleanup(() => {
    clearTimeout(timer);
    void listening.then((stop) => stop());
  });
}
