/**
 * Says so when a conversation that is not on screen finishes, fails or needs the person:
 * quietly in the toolbar, and through Windows as well while Nagi is behind other windows.
 */
import { onCleanup } from "solid-js";
import { session, settings, workspace, workspaces } from "../../lib/app-state";
import type { AgentEvent, ThreadSummary } from "../../lib/contracts";
import { call, on } from "../../lib/ipc";
import { showToast } from "../../ui";
import { conversationInSight, focusComposer, openThread } from "../conversation";
import { closeSettings, settingsOpen } from "../settings/state";
import { attempt } from "./data";
import { goToBuild } from "./navigate";
import { isWorking, STATE_WORD, type ThreadState, threadState } from "./threads";
import type { ShellActions } from "./types";
import { showPanel, showTalk } from "./view";
import { frameState } from "./window-frame";
import { isBrowsing } from "./workspaces";
import { inYouTime } from "./you-time";

export interface Notice {
  thread: ThreadSummary;
  state: ThreadState;
}

/** The first is what "Open" goes to when there are several. */
const PRESSING: ThreadState[] = ["approval", "question", "failed", "cut", "review", "done"];

export const byPressing = (all: readonly Notice[]): Notice[] =>
  [...all].sort((a, b) => PRESSING.indexOf(a.state) - PRESSING.indexOf(b.state));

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
    const state = threadState(thread, null);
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
  const outside = workspaces().find(isBrowsing) ?? workspace();
  const [projects, others] = await Promise.all([
    call("rail_load"),
    outside ? call("thread_list", { workspaceId: outside.id }) : [],
  ]);
  const seen = new Set(projects.threads.map((t) => t.id));
  return [...projects.threads, ...others.filter((t) => !seen.has(t.id))];
}

export function useNotices(actions: Pick<ShellActions, "openWorkspace">): void {
  const ended = new Set<string>();
  const asking = new Set<string>();
  /** What the notice on screen speaks of, the newest state of each. */
  let said = new Map<string, Notice>();
  let still = () => false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const inSight = (id: string) => !settingsOpen() && conversationInSight(id);

  const open = ({ thread }: Notice) =>
    attempt("Couldn't open that conversation", async () => {
      closeSettings();
      if (workspace()?.id !== thread.workspaceId) {
        const target =
          workspaces().find((w) => w.id === thread.workspaceId) ??
          (await call("workspace_browsing"));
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
      hold: () => !frameState().focused,
    });
  };

  const sayThroughWindows = async (news: readonly Notice[]) => {
    if (Notification.permission !== "granted") await Notification.requestPermission();
    // One with the same tag takes the place of the last.
    const shown = new Notification("Nagi", { body: wording(news), tag: "conversations" });
    shown.onclick = () => {
      shown.close();
      void call("app_to_front").catch(() => {});
      const [first] = byPressing(news);
      if (first) void open(first);
    };
  };

  const look = async () => {
    const news = newsOf(await everyThread(), ended, asking);
    if (!settings()?.ai.notices) return;
    const away = !frameState().focused;
    const unseen = news.filter((n) => !inSight(n.thread.id));
    if (!still()) said = new Map();
    for (const n of unseen) said.set(n.thread.id, n);
    for (const id of said.keys()) if (inSight(id)) said.delete(id);
    // In You Time the button in the corner says it. Only what was asked there speaks up.
    for (const { thread } of said.values()) {
      if (inYouTime() && thread.workspaceId !== workspace()?.id) said.delete(thread.id);
    }
    if (said.size > 0 && unseen.length > 0) say();
    if (away && news.length > 0) {
      const all = new Map([...said, ...news.map((n) => [n.thread.id, n] as const)]);
      await sayThroughWindows([...all.values()]);
    }
  };

  const listening = on("agent:event", (e) => {
    if (!worthALook(e)) return;
    if (e.kind === "state") ended.add(e.threadId);
    // The last of several has the say, so that they become one notice.
    clearTimeout(timer);
    timer = setTimeout(() => void look().catch(() => {}), TOGETHER);
  });
  onCleanup(() => {
    clearTimeout(timer);
    void listening.then((stop) => stop());
  });
}
