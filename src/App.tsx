import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  createEffect,
  createMemo,
  createSignal,
  lazy,
  onCleanup,
  onMount,
  Show,
  on as track,
} from "solid-js";
import { useApps } from "./features/apps";
import {
  attachBrowserEvents,
  attachFind,
  BrowserPane,
  closeTab,
  navigateInput,
  newTab,
  pageThere,
  reopenTab,
  selectTab,
} from "./features/browser";
import {
  EditorPane,
  endPreview,
  FilesPane,
  PreviewPane,
  projectChanged,
  ReviewPane,
  refreshOpenFiles,
  TerminalPane,
} from "./features/build";
import { attachContextMenu } from "./features/context-menu";
import {
  attachConversationEvents,
  loadProviders,
  onRevealPage,
  showWorkspace,
} from "./features/conversation";
import { followAsked } from "./features/handoff/asked";
import { followService } from "./features/handoff/service";
import { loadHandoffs } from "./features/handoff/state";
import { News, tellNews } from "./features/news";
import { keepSelection, SaveToNotebook, saveToNotebook } from "./features/notebook";
import { ManagerSheet } from "./features/passwords/ManagerSheet";
import { attachPlayer } from "./features/player";
import { followProviders } from "./features/providers/state";
import { showCitedInResearch } from "./features/research";
import { freshStart, openSettings, SettingsLayers, startUp } from "./features/settings";
import {
  attempt,
  bookmarks,
  CaptionButtons,
  type ConversationPaneProps,
  Greeting,
  missedPassage,
  type NotebookPaneProps,
  reorderTabs,
  runCombo,
  runPageAction,
  Shell,
  type ShellActions,
  type ShellPanes,
  showNotebook,
  showPage,
  useNotices,
  useRequests,
  useWindowFrame,
} from "./features/shell";
import { keepPlace } from "./features/shell/places";
import { attachSiteIcons } from "./features/shell/site-icons";
import { leaving } from "./features/shell/way-back";
import { prepareSky } from "./features/sky";
import { dismissArchivedProject, loadSpaces, SpaceDialogs } from "./features/spaces";
import { askWhetherHere } from "./features/t3";
import { useBuild, useBuildAside } from "./features/t3/follow";
import { useAppearance } from "./features/themes/appearance";
import { askedAgain, Welcome, welcoming } from "./features/welcome";
import { ending, setEnding, unlessAtWork } from "./features/windows/at-work";
import { useWindows } from "./features/windows/follow";
import { goNow } from "./features/windows/leave";
import { saveAll } from "./features/windows/save";
import {
  closeWorkspace,
  openWorkspace,
  previewTabId,
  runtime,
  session,
  setSession,
  setSettings,
  setTabs,
  settings,
  setWorkspaces,
  tabs,
  workspace,
} from "./lib/app-state";
import type { SelectionCapture, SessionState } from "./lib/contracts";
import { onFirstPicture } from "./lib/first-picture";
import { flushAll } from "./lib/flush";
import { AppError, call, on } from "./lib/ipc";
import { normalizeSettings } from "./lib/settings";
import { comeHome, extraWindows, isMain, tabsOnly } from "./lib/windows";
import { Button, Dialog, MenuHost, showToast, ToastHost } from "./ui";

/** Not needed for the first screen, so they load right after it. */
const Conversation = lazy(async () => ({
  default: (await import("./features/conversation/Conversation")).Conversation,
}));
const Notebook = lazy(async () => ({
  default: (await import("./features/notebook/Notebook")).Notebook,
}));
const Research = lazy(async () => ({
  default: (await import("./features/research/Research")).Research,
}));
const ResearchSide = lazy(async () => ({
  default: (await import("./features/research/Side")).ResearchSide,
}));
const ResearchDialogs = lazy(async () => ({
  default: (await import("./features/research/Dialogs")).Dialogs,
}));

const keep = async (capture: SelectionCapture | null) => {
  if (!capture) {
    showToast("Select some text on the page first.");
    return;
  }
  // The project may have changed while the page was being read.
  if (capture.tabId !== previewTabId() && !tabs.some((t) => t.id === capture.tabId)) return;
  const note = await keepSelection(capture);
  const show = () => {
    const here = note.workspaceId === workspace()?.id;
    showNotebook(here ? { notebookId: note.notebookId, noteId: note.id } : null);
  };
  showToast(
    capture.truncated ? "Kept the first 20,000 characters in Notebook" : "Kept in Notebook",
    { action: { label: "Show", run: show } },
  );
};

const actions: ShellActions = {
  newTab,
  closeTab,
  reopenTab,
  selectTab,
  navigateInput,
  back: (id) => call("browser_back", { id }),
  forward: (id) => call("browser_forward", { id }),
  reload: (id) => call("browser_reload", { id }),
  stop: (id) => call("browser_stop", { id }),
  toggleBookmark: async (id) => {
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return;
    const url = runtime[id]?.url ?? tab.url;
    const known = bookmarks().find((b) => b.url === url);
    if (known) await call("bookmark_remove", { id: known.id });
    else {
      const title = runtime[id]?.title || tab.title;
      await call("bookmark_add", { workspaceId: tab.workspaceId, url, title });
    }
  },
  setTabPinned: async (id, pinned) => {
    await call("tab_set_pinned", { id, pinned });
    setTabs((t) => t.id === id, pinned ? { pinned, groupId: null } : { pinned });
  },
  keepSelection: async (id) => keep(await call("browser_capture_selection", { id })),
  openWorkspace: async (target, at) => {
    await Promise.all([flushAll(), endPreview()]);
    keepPlace();
    leaving(target);
    await openWorkspace(target, { at });
    dismissArchivedProject(target.id);
    await freshStart(actions);
    // Modes come back with what was open in them last, which is this now.
    void loadSpaces().catch(() => {});
  },
  closeWorkspace: async () => {
    if (!(await comeHome()))
      throw new AppError("busy", "Another window has something that is not saved.");
    await Promise.all([flushAll(), endPreview()]);
    await closeWorkspace();
    const [all] = await Promise.all([call("workspace_list"), loadSpaces()]);
    setWorkspaces(all);
  },
};

/** A tab that was pulled out leaves its group, and the ones that are pinned. */
async function settleIn(): Promise<void> {
  if (!tabsOnly()) return;
  for (const { id, pinned } of tabs) if (pinned) await actions.setTabPinned(id, false);
  if (tabs.some((t) => t.groupId)) {
    await reorderTabs(
      tabs.map((t) => t.id),
      tabs.map(() => null),
    );
  }
}

function NotebookPane(props: NotebookPaneProps) {
  return <Show when={workspace()?.id}>{(id) => <Notebook {...props} workspaceId={id()} />}</Show>;
}

function ConversationPane(props: ConversationPaneProps) {
  const project = {
    onProjectChanged: () => {
      projectChanged();
      void refreshOpenFiles();
    },
  };
  return <Conversation {...props} {...project} onSaveToNotebook={saveToNotebook} />;
}

const realPanes: ShellPanes = {
  browser: BrowserPane,
  preview: () => <PreviewPane browser={BrowserPane} />,
  notebook: NotebookPane,
  conversation: ConversationPane,
  research: Research,
  researchList: ResearchSide,
  changes: ReviewPane,
  files: () => <FilesPane onOpen={() => setSession("buildTool", "editor")} />,
  editor: EditorPane,
  terminal: TerminalPane,
};

const HandoffSheet = lazy(async () => ({
  default: (await import("./features/handoff/HandoffSheet")).HandoffSheet,
}));

/** `panes` replaces some of the real ones, for the browser-only preview of the interface. */
export default function App(props: {
  panes?: Partial<ShellPanes>;
  /** What a window beside the main one starts from. */
  begin?: { workspaceId: string; session: SessionState | null };
}) {
  const [ready, setReady] = createSignal(false);
  /** How many pages could not be saved when the window was closing. */
  const [unsaved, setUnsaved] = createSignal(0);
  const quit = () => void (isMain() ? call("app_quit") : goNow());
  const saveAndQuit = async () => {
    // Without this Nagi counts as hanging, and ends before a slow disk has taken everything.
    void call("app_saving").catch(() => {});
    const [mine, home] = await Promise.all([saveAll(), comeHome().catch(() => false)]);
    // A window that is still there has something that it could not save.
    const left = mine + (home ? 0 : Math.max(1, extraWindows().length));
    if (left === 0) return quit();
    setUnsaved(left);
    await call("app_stay");
  };
  useAppearance();
  useWindowFrame();
  useRequests();
  useWindows(actions, setUnsaved);
  if (isMain()) {
    useNotices(actions);
    followService();
    useApps({
      openTab: (url) => void attempt("Couldn't open that page", () => showPage(url, null, actions)),
    });
    const isAt = (tab: { id: string; url: string }, place: string) =>
      (runtime[tab.id]?.url ?? tab.url).startsWith(place);
    useBuild({
      openTab: (url) => void attempt("Couldn't open that page", () => showPage(url, null, actions)),
      openPage: async (workspaceId, url) => {
        const all = await call("workspace_list");
        setWorkspaces(all);
        const target = all.find((one) => one.id === workspaceId);
        if (target && workspace()?.id !== workspaceId) await actions.openWorkspace(target);
        const known = tabs.find((tab) => isAt(tab, url));
        await showPage(known ? null : url, known?.id ?? null, actions);
        if (known) await actions.reload(known.id);
      },
      refreshPages: (origin) => {
        for (const tab of tabs) {
          if (isAt(tab, `${origin}/`)) void Promise.resolve(actions.reload(tab.id)).catch(() => {});
        }
      },
    });
  } else useBuildAside();
  createEffect(() => {
    const theme = settings()?.theme;
    if (!theme || props.panes) return;
    void getCurrentWindow()
      .setTheme(theme === "system" ? null : theme)
      .catch(() => {});
  });
  // Trusting a project replaces its record, so watch which project it is.
  const projectId = createMemo(() => workspace()?.id);
  createEffect(
    track(projectId, () => void attempt("Couldn't load your conversations", showWorkspace)),
  );
  onRevealPage((url, tabId) => showPage(url, tabId, actions), missedPassage);
  showCitedInResearch();
  createEffect(() => {
    if (askedAgain() && workspace())
      void attempt("Couldn't show the welcome", () => actions.closeWorkspace());
  });
  onMount(async () => {
    onCleanup(attachContextMenu());
    // What was started from conversations only adds to them, so nothing waits for it.
    void loadHandoffs().catch(() => {});
    const stops = [
      attachBrowserEvents(),
      attachConversationEvents(),
      attachFind(),
      attachPlayer(),
      followAsked(),
      followProviders(),
      attachSiteIcons(),
      on("browser:shortcut", ({ combo, tabId }) => void runCombo(combo, tabId)),
      on("browser:action", runPageAction),
      on(
        "browser:capture",
        (capture) => void attempt("Couldn't keep that passage", () => keep(capture)),
      ),
      on("file:changed", ({ workspaceId }) => {
        if (workspaceId !== workspace()?.id) return;
        projectChanged();
        void refreshOpenFiles();
      }),
      on("work:changed", ({ workspaceId }) => {
        if (workspaceId !== workspace()?.id) return;
        projectChanged();
        void refreshOpenFiles();
      }),
      on("app:closing", () => {
        if (!unlessAtWork("Quit", () => void saveAndQuit())) void call("app_stay");
      }),
    ];
    onCleanup(() => {
      for (const s of stops) void s.then((off) => off());
    });
    await attempt("Couldn't load your projects", async () => {
      const [loaded, projects, repaired, migratedNotice] = await Promise.all([
        call("settings_load"),
        call("workspace_list"),
        call("storage_recovery"),
        call("migration_notice"),
        loadSpaces(),
        askWhetherHere(),
      ]);
      setSettings(normalizeSettings(loaded));
      setWorkspaces(projects);
      if (repaired) showToast(repaired, { error: true });
      else if (migratedNotice) showToast(migratedNotice);
      if (import.meta.env.DEV && props.panes && new URLSearchParams(location.search).has("open")) {
        if (projects[0]) await openWorkspace(projects[0]);
      }
    });
    // Before the first screen, so the greeting does not flash past.
    const { begin } = props;
    await attempt("Couldn't pick up where you left off", () =>
      begin
        ? openWorkspace({ id: begin.workspaceId }, { follows: true, state: begin.session })
        : startUp(actions),
    );
    if (begin) await attempt("Couldn't free that tab", settleIn);
    if (!workspace()) await prepareSky();
    setReady(true);
    if (!begin) void loadProviders().catch(() => {});
    if (!props.panes) void tellNews();
    // The window opens on this picture. One made for a tab has the tab's page in it.
    onFirstPicture(() => {
      const shown = tabsOnly() ? pageThere(session.activeTabId) : Promise.resolve();
      void shown.then(() => call("app_ready")).catch(() => {});
    });
    requestAnimationFrame(() => {
      requestIdleCallback(() => {
        void Conversation.preload();
        void Notebook.preload();
        void Research.preload();
        void ResearchSide.preload();
        void import("./features/notebook/editor/PageEditor");
      });
    });
  });
  const panes = () => ({ ...realPanes, ...props.panes });
  return (
    <>
      <Show when={ready()}>
        <Show
          when={workspace()}
          fallback={
            <Show
              when={welcoming()}
              fallback={<Greeting actions={actions} onSettings={() => openSettings()} />}
            >
              <Welcome actions={actions} />
            </Show>
          }
        >
          <Shell panes={panes()} actions={actions} onSettings={() => openSettings()} />
        </Show>
        <SettingsLayers actions={actions} />
        <News />
        <SpaceDialogs actions={actions} />
        <Show when={workspace()}>
          <SaveToNotebook onShow={showNotebook} />
          <ResearchDialogs />
          <HandoffSheet />
        </Show>
      </Show>
      <Dialog
        open={ending() !== null}
        title={`${ending()?.verb ?? "Quit"} anyway?`}
        onClose={() => setEnding(null)}
        footer={
          <>
            <Button kind="quiet" autofocus onClick={() => setEnding(null)}>
              Not now
            </Button>
            <Button
              kind="danger"
              onClick={() => {
                const go = ending()?.go;
                setEnding(null);
                go?.();
              }}
            >
              {ending()?.verb} anyway
            </Button>
          </>
        }
      >
        <p>
          {ending()?.what.join(" ")} {ending()?.verb === "Quit" ? "Quitting" : "Going on"} now stops{" "}
          {ending()?.what.length === 1 && /^An? /.test(ending()?.what[0] ?? "") ? "it" : "them"}.
        </p>
      </Dialog>
      <Dialog
        open={unsaved() > 0}
        title={isMain() ? "Quit anyway?" : "Close anyway?"}
        onClose={() => setUnsaved(0)}
        footer={
          <>
            <Button kind="quiet" autofocus onClick={() => setUnsaved(0)}>
              {isMain() ? "Keep Nagi open" : "Keep it open"}
            </Button>
            <Button kind="danger" onClick={quit}>
              {isMain() ? "Quit anyway" : "Close anyway"}
            </Button>
          </>
        }
      >
        <p>
          {unsaved() === 1 ? "Something" : `${unsaved()} things`} you wrote could not be saved.
          {isMain() ? "Quitting" : "Closing"} now loses it.
        </p>
      </Dialog>
      <CaptionButtons />
      <MenuHost />
      <ManagerSheet />
      <ToastHost />
    </>
  );
}
