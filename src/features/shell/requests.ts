/**
 * What builds ask, in every project. A request from a conversation that is not on screen comes
 * to the person: a sound, and a card in the corner of the window that can be answered there.
 */
import { createEffect, createSignal, on as follow, onCleanup, onMount } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { overlays, session, settings } from "../../lib/app-state";
import type { AgentEvent, OpenQuestion } from "../../lib/contracts";
import { call, on } from "../../lib/ipc";
import { AI } from "../../lib/prefs/ai";
import { isMain } from "../../lib/windows";
import { modalOpen } from "../../ui/overlay";
import { finding } from "../browser/find";
import { conversationInSight } from "../conversation";
import { settingsOpen } from "../settings/state";
import { buildAsks } from "../t3/as-work";
import { newBuild } from "../t3/state";
import { isFirst, nagiInFront, seenElsewhere } from "../windows/sight";
import { chime } from "./chime";
import { focusedTabId } from "./view";
import { pageFullscreen } from "./window-frame";

/** Oldest first. */
const [asked, setAsked] = createStore<{ all: OpenQuestion[] }>({ all: [] });
export const requests = () => asked.all;

const [arrived, setArrived] = createSignal<ReadonlySet<string>>(new Set());
/** Places on screen that can show what arrives. */
const [corners, setCorners] = createSignal(0);
export function useCorner(): void {
  onMount(() => setCorners((n) => n + 1));
  onCleanup(() => setCorners((n) => n - 1));
}

const wanted = (which: "requests" | "sound") => settings()?.ai?.[which] ?? AI[which];
/** Build shows its own requests, but a search only waits here. */
const inBuild = (q: OpenQuestion) =>
  !!q.service && !q.requestId.startsWith("nagi-") && session.layout === "build" && !settingsOpen();
const inSight = (q: OpenQuestion) =>
  inBuild(q) || seenElsewhere(q.threadId) || (!settingsOpen() && conversationInSight(q.threadId));

/** Whether a request comes to the corner of the window, so that nothing else need speak of it. */
export const comesToCorner = () => corners() > 0 && wanted("requests");

/** The list beside a build says it already, and a card would lie over that list. */
const listed = () => session.layout === "build" && session.panels.build.railOpen && !newBuild();

/** What came by itself and has not been answered, put off or gone to. */
export const arriving = (): OpenQuestion[] =>
  !isFirst() ||
  listed() ||
  settingsOpen() ||
  modalOpen() ||
  pageFullscreen() ||
  // A menu, the downloads or the words to find are being used, and it would lie over them.
  overlays() > 0 ||
  finding(focusedTabId() ?? "")
    ? []
    : asked.all.filter((q) => arrived().has(q.requestId) && !inSight(q));

/** The button in the corner still says how many wait. */
export const putOff = () => setArrived(new Set<string>());

const known = new Set<string>();
/** Several helpers may ask at the same moment, and are heard once. */
const TOGETHER = 60;

async function look(): Promise<void> {
  const all = [...(await call("agent_questions")), ...buildAsks()].sort(
    (a, b) => a.askedAt - b.askedAt,
  );
  const fresh = all.filter((q) => !known.has(q.requestId));
  for (const q of fresh) known.add(q.requestId);
  setAsked("all", reconcile(all, { key: "requestId" }));
  const open = new Set(all.map((q) => q.requestId));
  const unseen = fresh.filter((q) => !inSight(q) || !nagiInFront());
  if (wanted("requests")) {
    const news = unseen.map((q) => q.requestId);
    setArrived((now) => new Set([...[...now].filter((id) => open.has(id)), ...news]));
  }
  // One of Nagi's windows is enough to be heard.
  if (unseen.length > 0 && isMain() && wanted("sound")) chime();
}

const about = (e: AgentEvent) =>
  e.kind === "approval" || e.kind === "answered" || (e.kind === "state" && asked.all.length > 0);

/** Follows what is asked for as long as the window is there. */
export function useRequests(): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void look().catch(() => {}), TOGETHER);
  };
  const listening = on("agent:event", (e) => {
    if (about(e)) soon();
  });
  onMount(soon);
  const waiting = () =>
    buildAsks()
      .map((q) => q.requestId)
      .join();
  createEffect(follow(waiting, soon, { defer: true }));
  onCleanup(() => {
    clearTimeout(timer);
    known.clear();
    putOff();
    setAsked("all", []);
    void listening.then((stop) => stop());
  });
}
