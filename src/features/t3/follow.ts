/** What the window does with what comes from Build: links, keys, projects and news. */
import { createEffect, createSignal, on, onCleanup } from "solid-js";
import {
  session,
  settings,
  setWorkspace,
  setWorkspaces,
  tabs,
  workspace,
} from "../../lib/app-state";
import type { T3Thread } from "../../lib/commands/t3";
import { call, on as listen } from "../../lib/ipc";
import { dismissKey, showToast } from "../../ui";
import { conversationInSight } from "../conversation/seen";
import { handoffs } from "../handoff/state";
import { settingsOpen } from "../settings/state";
import { attempt } from "../shell/data";
import { goToLayout, showInBuild } from "../shell/navigate";
import { comesToCorner } from "../shell/requests";
import { runCombo } from "../shell/shortcuts";
import { arrangement, pageBeside, peek, setPeek } from "../shell/view";
import { nagiInFront } from "../windows/sight";
import { followLook } from "./look";
import { newsOf, wording } from "./news";
import {
  attachT3,
  forgetSent,
  isNewTo,
  knownThreads,
  listThreads,
  newBuild,
  openPagesWith,
  openThread,
} from "./state";

const inSight = () => session.layout === "build" && !settingsOpen() && !!workspace();

/** The card in the conversation that asked for it says how it stands. */
const cardInSight = (threadId: string) =>
  !settingsOpen() &&
  handoffs.some(
    (h) =>
      h.detail.serviceId === threadId && !!h.fromThreadId && conversationInSight(h.fromThreadId),
  );

interface Options {
  openTab: (url: string) => unknown;
  /** Opens it in its project, or shows the tab that has it already, as it is now. */
  openPage: (workspaceId: string, url: string) => unknown;
  /** Loads the tabs with pages of this address again. */
  refreshPages: (origin: string) => unknown;
}

/** Where the pages come from that were opened out of a conversation. */
const opened = new Map<string, string>();

async function showPageOf(asked: { threadId: string; path: string }, options: Options) {
  const { workspaceId, url } = await call("t3_page", asked);
  opened.set(asked.threadId, new URL(url).origin);
  // The way to Build leads to this conversation, also when it was never on screen.
  isNewTo(workspaceId);
  void openThread(asked.threadId).catch(() => {});
  await options.openPage(workspaceId, url);
}

/** Call once, in the main window, which is the one with Build's page. */
export function useBuild(options: Options): void {
  const started = Date.now();
  forgetSent();
  followLook();
  openPagesWith((asked) => showPageOf(asked, options));
  onCleanup(() => openPagesWith(null));
  /** Loads the pages of this address again if their files are not what they show. */
  const freshen = (url: string) =>
    void call("preview_changed", { url }).then(
      (changed) => changed && options.refreshPages(new URL(url).origin),
      () => {},
    );
  createEffect(
    on(listThreads, (now, before) => {
      const was = new Map(before?.map((one) => [one.id, one]));
      for (const { id, state, updatedAt } of now) {
        const origin = opened.get(id);
        const then = was.get(id);
        // A quick turn has ended before anyone saw it work, so its time says it too.
        const moved = then?.state !== state || then.updatedAt !== updatedAt;
        if (origin && state !== "working" && moved) freshen(origin);
      }
    }),
  );
  // Back at a page whose files were changed meanwhile, such as by an undo, it is as they are now.
  createEffect(
    on(
      [() => session.layout === "browse" || pageBeside(), () => session.activeTabId],
      ([seen, id]) => {
        const url = tabs.find((tab) => tab.id === id)?.url;
        if (seen && url?.startsWith("http://127.0.0.1:")) freshen(url);
      },
    ),
  );
  // Someone who went there without the button has no use for it any more.
  const [spoken, setSpoken] = createSignal<string[]>([]);
  createEffect(() => {
    if (!spoken().length || !(inSight() || spoken().every(cardInSight))) return;
    setSpoken([]);
    dismissKey("build");
  });
  createEffect(
    on(knownThreads, (now, before) => {
      const news = newsOf(before ?? null, now ?? [], started);
      const [first] = news;
      if (!first || !newBuild() || !settings()?.ai.notices) return;
      const open = () =>
        void attempt("Couldn't open that conversation", () =>
          showInBuild((news.find((one) => !cardInSight(one.id)) ?? first).id),
        );
      // What asks comes to the corner by itself, and can be answered there.
      const cornered = (one: T3Thread) => (one.asks?.length ?? 0) > 0 && comesToCorner();
      const unseen = news.filter((one) => !cardInSight(one.id) && !cornered(one));
      if (!inSight() && unseen.length) {
        showToast(wording(unseen), { key: "build", action: { label: "Open", run: open } });
        setSpoken(unseen.map((one) => one.id));
      }
      if (!nagiInFront()) void sayThroughWindows(wording(news), open);
    }),
  );
  const stops = [
    attachT3(),
    listen("t3:mode", ({ mode }) => {
      // Asked for in the list, which stands where the sidebar is going to be and is out.
      const was = peek();
      if (arrangement().compact) setPeek("pointer");
      if (!goToLayout(mode)) setPeek(was);
    }),
    listen("t3:link", ({ url }) => void options.openTab(url)),
    listen(
      "t3:page",
      (asked) => void attempt("Couldn't open that page", () => showPageOf(asked, options)),
    ),
    listen("t3:shortcut", ({ combo }) => void runCombo(combo)),
    listen("t3:projects", () => {
      void attempt("Couldn't load your projects", async () => {
        const all = await call("workspace_list");
        setWorkspaces(all);
        const here = all.find((one) => one.id === workspace()?.id);
        if (here) setWorkspace(here);
      });
    }),
  ];
  onCleanup(() => {
    for (const stop of stops) void stop.then((off) => off());
  });
}

/** The same for every other window. The main one follows the news, the look and the tabs. */
export function useBuildAside(): void {
  const stops = [attachT3(), listen("t3:shortcut", ({ combo }) => void runCombo(combo))];
  onCleanup(() => {
    for (const stop of stops) void stop.then((off) => off());
  });
}

async function sayThroughWindows(body: string, open: () => void) {
  if (Notification.permission !== "granted") await Notification.requestPermission();
  const shown = new Notification("Nagi", { body, tag: "build" });
  shown.onclick = () => {
    shown.close();
    void call("app_to_front").catch(() => {});
    open();
  };
}
