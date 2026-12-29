/** What the window does with what comes from Build: links, keys, projects and news. */
import { createEffect, on, onCleanup } from "solid-js";
import { session, settings, setWorkspace, setWorkspaces, workspace } from "../../lib/app-state";
import { call, on as listen } from "../../lib/ipc";
import { showToast } from "../../ui";
import { settingsOpen } from "../settings/state";
import { attempt } from "../shell/data";
import { goToLayout } from "../shell/navigate";
import { runCombo } from "../shell/shortcuts";
import { nagiInFront } from "../windows/sight";
import { followLook } from "./look";
import { newsOf, wording } from "./news";
import { attachT3, listThreads, newBuild, openThread } from "./state";

const inSight = () => session.layout === "build" && !settingsOpen() && !!workspace();

async function show(threadId: string) {
  if (!goToLayout("build")) return;
  await openThread(threadId);
}

/** Call once, in the main window, which is the one with Build's page. */
export function useBuild(options: { openTab: (url: string) => unknown }): void {
  followLook();
  createEffect(
    on(listThreads, (now, before) => {
      const news = newsOf(before ?? [], now);
      const [first] = news;
      if (!first || !newBuild() || !settings()?.ai.notices) return;
      const open = () => void attempt("Couldn't open that conversation", () => show(first.id));
      if (!inSight()) {
        showToast(wording(news), { key: "build", action: { label: "Open", run: open } });
      }
      if (!nagiInFront()) void sayThroughWindows(wording(news), open);
    }),
  );
  const stops = [
    attachT3(),
    listen("t3:mode", ({ mode }) => void goToLayout(mode)),
    listen("t3:link", ({ url }) => void options.openTab(url)),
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

async function sayThroughWindows(body: string, open: () => void) {
  if (Notification.permission !== "granted") await Notification.requestPermission();
  const shown = new Notification("Nagi", { body, tag: "build" });
  shown.onclick = () => {
    shown.close();
    void call("app_to_front").catch(() => {});
    open();
  };
}
