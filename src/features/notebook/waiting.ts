/**
 * A reply that waits in a page can belong to any conversation of the project, and only the
 * open one is loaded. This looks into the others once, without opening them, and sets their
 * waiting replies aside, where pages find them.
 */
import { createEffect, createRoot } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { ThreadSummary } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { conversation, isActive, threadId } from "../conversation";
import { setConversation } from "../conversation/state";

const looked = new Set<string>();
// The list is empty for a moment when a project opens, and what was set aside is gone then.
createRoot(() =>
  createEffect(() => {
    if (conversation.list.length === 0) looked.clear();
  }),
);

/** A conversation that still works is left until it is done, so no part of a reply is missed. */
const next = () =>
  conversation.list.find(
    (t) => t.state && !isActive(t.state) && t.id !== threadId() && !looked.has(t.id),
  );

async function look({ id, workspaceId }: ThreadSummary): Promise<void> {
  const { runs } = await call("thread_open", { workspaceId, threadId: id });
  // Meanwhile it may have been opened, or the project closed.
  if (workspace()?.id !== workspaceId || threadId() === id) return;
  const waiting = runs.filter((r) => r.target?.outcome === "open");
  if (!waiting.length) return;
  setConversation("aside", (all) => [
    ...all.filter((r) => !waiting.some((w) => w.id === r.id)),
    ...waiting,
  ]);
}

let walking = false;
async function walk(): Promise<void> {
  if (walking) return;
  walking = true;
  for (let thread = next(); thread; thread = next()) {
    looked.add(thread.id);
    // One that was deleted meanwhile has nothing to show.
    await look({ ...thread }).catch(() => {});
  }
  walking = false;
}

/** Use where a page is shown. */
export function findWaitingReplies(): void {
  createEffect(() => {
    if (next()) void walk();
  });
}
