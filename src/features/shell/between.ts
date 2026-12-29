/**
 * Taking conversations between Browse, Research and Build. Opening one somewhere else leaves
 * it filed where it is. Only moving files it anew, and only the person does that.
 */
import { createSignal } from "solid-js";
import { session, workspace, workspaces } from "../../lib/app-state";
import type { Origin, Thread, ThreadContent } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { elsewhere } from "../../lib/windows";
import { showToast } from "../../ui";
import {
  briefFrom,
  conversation,
  filed,
  focusComposer,
  newThread,
  openThread,
  replyText,
} from "../conversation";
import { newBuild } from "../t3";
import { attempt } from "./data";
import { layoutOf } from "./layouts";
import { askProjectForBuild, askProjectForCopy } from "./move";
import { goToBuild, goToLayout } from "./navigate";
import { refreshAll } from "./rail";
import type { ShellActions } from "./types";
import { showPanel, showTalk } from "./view";
import { isBrowsing } from "./workspaces";

type Talk = Pick<Thread, "id" | "workspaceId">;
type Opens = Pick<ShellActions, "openWorkspace">;

/** The open conversation, or null while it is still a new one. */
export const openTalkOf = (): Talk | null => conversation.open?.thread ?? null;

/** Browsing without a project is not one of the projects, so it is only known while it is open. */
const projectOf = (talk: Talk) =>
  [workspace(), ...workspaces()].find((w) => w?.id === talk.workspaceId) ?? undefined;
/** Opens the project of a conversation when another one is open. */
export async function enterProject(talk: Talk, actions: Opens): Promise<void> {
  if (talk.workspaceId === workspace()?.id) return;
  const target = projectOf(talk) ?? (await call("workspace_browsing"));
  if (target.id === talk.workspaceId) await actions.openWorkspace(target);
}

/** Brings the conversation of this layout into view. */
function show(): void {
  if (session.layout === "build") showTalk();
  else showPanel("agent");
  focusComposer();
}

/** Shows a conversation in the layout that is open. */
export const openTalk = (talk: Talk, actions: Opens) =>
  attempt("Couldn't open that conversation", async () => {
    await enterProject(talk, actions);
    await openThread(talk.id);
    show();
  });

/** The same conversation in another mode. A new one has nothing to bring, so it stays there. */
export async function continueIn(talk: Talk | null, mode: Origin, actions: Opens): Promise<void> {
  if (mode === "build" && newBuild()) {
    if (!talk) return void goToLayout("build");
    return void attempt("Couldn't read the conversation", async () => {
      await (await import("../handoff/start")).buildFromTalk(talk);
    });
  }
  if (mode === "build" && isBrowsing(talk ? projectOf(talk) : workspace())) {
    return void askProjectForBuild([], talk?.id);
  }
  const workspaceId = talk?.workspaceId ?? workspace()?.id;
  const threadId = talk?.id ?? null;
  if (elsewhere(mode, { kind: "conversation", mode, threadId, workspaceId })) return;
  await attempt(`Couldn't open this in ${layoutOf(mode).label}`, async () => {
    if (talk) await enterProject(talk, actions);
    if (session.layout !== mode) goToLayout(mode);
    if (talk) await openThread(talk.id);
    show();
  });
}

/** A new conversation there with the same messages. The first one stays as it is. */
export async function copyTo(talk: Talk, origin: Origin, actions: Opens): Promise<void> {
  // Building needs a folder, so without a project the copy goes into one.
  if (origin === "build" && isBrowsing(projectOf(talk))) return void askProjectForCopy(talk.id);
  const { label } = layoutOf(origin);
  await attempt("Couldn't copy the conversation", async () => {
    const copy = await call("thread_copy", { threadId: talk.id, origin, workspaceId: null });
    await refreshAll();
    showToast(`Copied to ${label}`, {
      action: { label: "Open", run: () => void continueIn(copy, origin, actions) },
    });
  });
}

/** Files a conversation under a mode, and says so with a way back. */
export async function fileUnder(
  talk: Pick<Thread, "id" | "origin">,
  origin: Origin | null,
): Promise<void> {
  const before = talk.origin;
  await attempt("Couldn't move the conversation", async () => {
    filed(await call("thread_set_origin", { threadId: talk.id, origin }));
    await refreshAll();
    if (!origin) return void showToast("Back among the earlier conversations");
    const undo = () => void fileUnder({ id: talk.id, origin }, before);
    showToast(`${before ? "Moved to" : "Filed under"} ${layoutOf(origin).label}`, {
      action: { label: "Undo", run: undo },
    });
  });
}

const contentOf = async ({ id, workspaceId }: Talk): Promise<ThreadContent> =>
  conversation.open?.thread.id === id
    ? conversation.open
    : call("thread_open", { workspaceId, threadId: id });

/** The conversation whose pages are about to become a research. */
export const [starting, setStarting] = createSignal<ThreadContent | null>(null);
/** Asks first, showing what would be kept. */
export const askResearch = (talk: Talk, actions: Opens) =>
  attempt("Couldn't read the conversation", async () => {
    await enterProject(talk, actions);
    setStarting(await contentOf(talk));
  });

/**
 * A new Build conversation with a request made of what is known here: the research this
 * conversation belongs to, and its last answer. Nothing is sent.
 */
export const makeTask = (talk: Talk, actions: Opens) =>
  attempt("Couldn't make a task from this", async () => {
    await enterProject(talk, actions);
    const { runs } = await contentOf(talk);
    const { briefFor } = await import("../research/task");
    const brief = await briefFor(talk);
    const answer = runs.findLast((r) => r.mode === "ask" && r.state === "done" && replyText(r));
    const items = [...(brief ? [brief] : []), ...(answer ? [briefFrom(answer)] : [])];
    if (items.length) {
      const { buildFrom } = await import("../handoff/start");
      return buildFrom(items, talk.id);
    }
    if (isBrowsing(workspace())) return askProjectForBuild(items, talk.id);
    const workspaceId = workspace()?.id;
    if (elsewhere("build", { kind: "build", items, fresh: true, workspaceId })) return;
    goToLayout("build");
    await newThread();
    goToBuild(focusComposer);
  });
