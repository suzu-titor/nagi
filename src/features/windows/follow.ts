/**
 * Keeps this window in step with the others: which there are, the project they are in, the tabs
 * that come and go, and lists that another window has changed.
 */
import { createEffect, createMemo, onCleanup, onMount, on as track } from "solid-js";
import {
  openWorkspace,
  session,
  setSettings,
  setWorkspaces,
  syncTabs,
  tabs,
  takeBack,
  workspace,
} from "../../lib/app-state";
import type { CarryAt, ExtraWindow } from "../../lib/commands/windows";
import type { Commands, Layout } from "../../lib/contracts";
import { flushAll } from "../../lib/flush";
import { AppError, call, on, onCall } from "../../lib/ipc";
import { normalizeSettings } from "../../lib/settings";
import {
  type Area,
  extraWindows,
  hear,
  isAway,
  isMain,
  modesHere,
  ownWindow,
  type Said,
  say,
  setExtraWindows,
  type Task,
  tabsOnly,
} from "../../lib/windows";
import { endPreview, letGoOfFiles } from "../build";
import { conversationInSight, draftElsewhere, letGo, refreshList, threadId } from "../conversation";
import { toldOf } from "../handoff/state";
import { forgetSaved, loadedNotebook, loadNotebooks, loadPages } from "../notebook/pages";
import { refreshBookmarks } from "../shell/data";
import { layoutOf } from "../shell/layouts";
import { goToLayout } from "../shell/navigate";
import { refreshPlaces } from "../shell/places";
import { refreshRail } from "../shell/rail";
import { tabTitle } from "../shell/tab-title";
import { rereadBuildFrames } from "../shell/tools";
import type { ShellActions } from "../shell/types";
import { frameState } from "../shell/window-frame";
import { loadSpaces } from "../spaces/state";
import { refreshStickies } from "../sticky";
import { reportBars } from "./bars";
import { over, placed, setOver } from "./carry";
import { awaitMode, wasWanted } from "./home";
import { goAway } from "./leave";
import { forgetWindows, noted } from "./sight";
import { place } from "./tab";
import { runTask } from "./tasks";

/** What each command changes that another window may be showing. */
const CHANGES: [RegExp, Area][] = [
  [/^bookmark_(?!list)/, "bookmarks"],
  [/^thread_(copy|create|delete|mark|move|rename|set_origin)$/, "threads"],
  [/^(agent|ask)_(start|accept|reject|delegate)$/, "threads"],
  [/^project_/, "threads"],
  [/^(note|notebook)_(?!list|cards|daily|mentions|search|picture|previews|export)/, "notes"],
  [/^note_daily$/, "notes"],
  [/^sticky_(?!list)/, "notes"],
  [
    /^research_(?!list|open|draft|save_draft|folder_list|highlight_list|source_(list|search|text))/,
    "research",
  ],
  [/^(workspace_(create_sample|forget|open_folder|set_trusted)$|space_(?!list))/, "projects"],
  [/^(tab_group_(?!list)|tab_(reorder|move)$)/, "groups"],
];
export const areaOf = (command: string): Area | undefined =>
  CHANGES.find(([names]) => names.test(command))?.[1];

/** Several changes usually come together. */
const TOGETHER = 120;

async function refresh(area: Area): Promise<void> {
  const id = workspace()?.id;
  if (area === "projects") {
    const [all] = await Promise.all([call("workspace_list"), loadSpaces()]);
    return void setWorkspaces(all);
  }
  if (!id) return;
  if (area === "bookmarks") return refreshBookmarks();
  if (area === "groups") return void (await Promise.all([syncTabs(), refreshPlaces()]));
  if (area === "threads") return void (await Promise.all([refreshList(), refreshRail()]));
  if (area === "research" && !isAway("research")) {
    const { loadAll } = await import("../research/state");
    return loadAll();
  }
  if (area !== "notes") return;
  forgetSaved();
  await Promise.all([loadNotebooks(id), refreshStickies()]);
  const book = loadedNotebook();
  if (book && !isAway("research")) await loadPages(id, book);
}

/** The work that only the main window does. */
const WORK: Record<string, () => Promise<(...given: never[]) => unknown>> = {
  startInquiry: async () => (await import("../handoff/inquiry")).startInquiry,
  stopInquiry: async () => (await import("../handoff/inquiry")).stopInquiry,
  resumeInquiry: async () => (await import("../handoff/inquiry")).resumeInquiry,
  startBuild: async () => (await import("../handoff/build")).startBuild,
  openPageOf: async () => (await import("../t3")).openPageOf,
  restart: async () => (await import("../settings/Performance")).restart,
  installUpdate: async () => (await import("../settings/updates")).installUpdate,
  switchTo: async () => (await import("../users/state")).switchTo,
  nameFrom: async () => (await import("../research/begin")).nameFrom,
};
async function work(asked: Extract<Said, { kind: "ask" }>): Promise<void> {
  const { id } = asked;
  try {
    const doing = await WORK[asked.work]?.();
    if (!doing) throw new AppError("internal", "The main window does not know how to do that.");
    const result = await doing(...(asked.given as never[]));
    say({ kind: "answer", id, result });
  } catch (cause) {
    const known = cause instanceof AppError;
    if (!known) console.error(cause);
    const message = known ? cause.message : "That did not work. Try again.";
    say({ kind: "answer", id, code: known ? cause.code : "internal", message });
  }
}

async function returned(mode: Layout): Promise<void> {
  const show = wasWanted(mode);
  letGo(mode);
  if (mode === "research") forgetSaved();
  await takeBack(mode);
  if (mode === "build") rereadBuildFrames();
  if (mode === "build") letGoOfFiles();
  if (mode === "research") {
    const { questionAgain } = await import("../research/question");
    await Promise.all([refresh("notes"), refresh("research"), questionAgain()]);
  }
  if (show) goToLayout(mode);
}

/**
 * Follows the other windows for as long as this one is there. `onLeft` hears how many pages
 * could not be saved when the window was to close.
 */
export function useWindows(
  actions: Pick<ShellActions, "openWorkspace" | "newTab" | "selectTab">,
  onLeft: (unsaved: number) => void,
): void {
  const changed = (list: ExtraWindow[]) => {
    const had = !isAway("build");
    setExtraWindows(list);
    forgetWindows(list);
    if (had && isAway("build")) {
      void endPreview();
      letGoOfFiles();
    }
    const [first] = modesHere();
    if (isAway(session.layout) && first) goToLayout(first);
    if (workspace()) void syncTabs().catch(() => {});
  };
  const follow = async (id: string) => {
    if (workspace()?.id === id) return;
    await Promise.all([flushAll(), endPreview()]);
    await openWorkspace({ id }, { follows: true });
  };
  const arrived = async ({ what, x, y }: CarryAt) => {
    setOver(null);
    if (what.kind !== "tab") return;
    await syncTabs();
    if (tabs.some((t) => t.id === what.id) && !place(what.id, { x, y })) actions.selectTab(what.id);
  };
  const leaving = async (keep: boolean, attempt: number) => onLeft(await goAway(keep, attempt));

  onMount(() => {
    const stops = [
      on("windows:changed", changed),
      on("windows:project", ({ workspaceId }) => void follow(workspaceId).catch(() => {})),
      on("window:leave", (e) => void leaving(e.keep, e.attempt).catch(() => {})),
      on("window:returned", ({ mode }) => void returned(mode).catch(() => {})),
      on("window:task", (task) => void runTask(task as Task, actions)),
      on("carry:over", (what) => setOver(placed(what))),
      on("carry:off", () => {
        // Let go on the switch, a mode is as good as asked back.
        const what = over()?.what;
        if (what?.kind === "mode") awaitMode(what.mode);
        setOver(null);
      }),
      on("carry:arrived", (e) => void arrived(placed(e)).catch(() => {})),
      on("settings:changed", (now) =>
        setSettings(normalizeSettings(now as Commands["settings_load"][1])),
      ),
    ];
    // Loaded again after a crash, the main window has to ask.
    if (isMain()) {
      void call("window_list")
        .then((list) => list?.length && changed(list))
        .catch(() => {});
    }
    onCleanup(() => {
      for (const stop of stops) void stop.then((off) => off());
    });
  });

  /** Set while the refresh goes on, whose own commands are no news. */
  const stale = new Set<Area>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refreshSoon = (area: Area) => {
    stale.add(area);
    clearTimeout(timer);
    timer = setTimeout(() => {
      const areas = [...stale];
      stale.clear();
      for (const each of areas) void refresh(each).catch(() => {});
    }, TOGETHER);
  };
  const listen = (said: Said) => {
    if (said.kind === "stale") refreshSoon(said.area);
    else if (said.kind === "handoff") toldOf(said.item);
    else if (said.kind === "ask" && isMain()) void work(said);
    else if (said.kind === "carrying") reportBars();
    else if (said.kind === "coming-home") awaitMode(said.mode);
    else if (said.kind === "sees") noted(said);
    else if (said.kind === "draft") draftElsewhere(said.threadId, said.draft);
    else if (said.kind === "where") tellSight();
    else if (said.kind === "show-tab" && tabs.some((t) => t.id === said.id)) {
      actions.selectTab(said.id);
      void call("app_to_front").catch(() => {});
    }
  };
  const inSight = () => {
    const id = threadId();
    return id && conversationInSight(id) ? id : null;
  };
  const tellSight = () =>
    say({
      ...{ kind: "sees", label: ownWindow()?.label ?? "main" },
      ...{ threadId: inSight(), focused: frameState().focused },
    });
  const several = createMemo(() => !isMain() || extraWindows().length > 0);
  createEffect(() => {
    if (!several()) return;
    const stop = hear(listen);
    onCall((command) => {
      const area = areaOf(command);
      if (area) say({ kind: "stale", area });
    });
    say({ kind: "where" });
    onCleanup(() => {
      stop();
      onCall(() => {});
    });
  });
  createEffect(
    track([inSight, () => frameState().focused, several], () => {
      if (several()) tellSight();
    }),
  );

  const name = createMemo(() => {
    const own = ownWindow();
    if (!own) return null;
    if (own.mode) return layoutOf(own.mode).label;
    const shown = tabs.find((t) => t.id === session.activeTabId);
    return shown ? tabTitle(shown) : null;
  });
  createEffect(() => {
    const now = name();
    if (now) void call("window_name", { name: now }).catch(() => {});
  });

  // A window of tabs ends with its last one.
  let had = false;
  createEffect(() => {
    if (!tabsOnly() || !workspace()) return;
    if (tabs.length) had = true;
    else if (had) void goAway(true).catch(() => {});
  });
  onCleanup(() => clearTimeout(timer));
}
