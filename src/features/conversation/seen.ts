import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { call } from "../../lib/ipc";
import { from } from "../handoff/state";
import { conversation, threadId } from "./state";

/** Marked as unread while it was on screen. It stays unread until it is opened again. */
const [kept, setKept] = createSignal<string | null>(null);
export const keepUnread = (id: string) => setKept(id);

/** How many places on screen show the open conversation. */
const [surfaces, setSurfaces] = createSignal(0);
/** Whether a person looking at the window sees this conversation. */
export const conversationInSight = (id: string) => surfaces() > 0 && threadId() === id;

/** Researches whose answer was read in the conversation they were asked for in. */
const readHere = new Set<string>();

/** Marks the open conversation as read once a person can see it. */
export function useSeen(surface: () => HTMLElement): void {
  const [visible, setVisible] = createSignal(false);
  onMount(() => {
    const look = () =>
      setVisible(document.visibilityState === "visible" && !surface().closest("[hidden]"));
    // Showing and hiding a pane changes its size.
    const watcher = new ResizeObserver(look);
    watcher.observe(surface());
    document.addEventListener("visibilitychange", look);
    look();
    onCleanup(() => {
      watcher.disconnect();
      document.removeEventListener("visibilitychange", look);
    });
  });
  createEffect(() => {
    if (!visible()) return;
    setSurfaces((n) => n + 1);
    onCleanup(() => setSurfaces((n) => n - 1));
  });
  createEffect(on(threadId, () => setKept(null), { defer: true }));
  createEffect(() => {
    const id = threadId();
    const unread = conversation.list.some((t) => t.id === id && t.unread);
    if (!id || !unread || !visible() || kept() === id) return;
    void call("thread_mark", { threadId: id, mark: "seen" }).catch(() => {});
  });
  // The card shows what a research found, so its own conversation has no news any more.
  createEffect(() => {
    if (!visible()) return;
    for (const h of from(threadId() ?? undefined)) {
      if (h.kind !== "research" || h.state !== "done" || !h.threadId) continue;
      const once = `${h.id} ${h.detail.endedAt}`;
      if (readHere.has(once)) continue;
      readHere.add(once);
      void call("thread_mark", { threadId: h.threadId, mark: "seen" }).catch(() => {});
    }
  });
}
