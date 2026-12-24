import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  Show,
  on as track,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import {
  attachBrowserEvents,
  BrowserPane,
  closeTab,
  navigateInput,
  newTab,
  reopenTab,
  selectTab,
} from "./features/browser";
import {
  EditorPane,
  FilesPane,
  PreviewPane,
  projectChanged,
  ReviewPane,
  refreshOpenFiles,
  stopPreview,
  TerminalPane,
} from "./features/build";
import {
  addContext,
  attachConversationEvents,
  Conversation,
  onRevealPage,
  showWorkspace,
} from "./features/conversation";
import * as notebook from "./features/notebook";
import {
  attempt,
  bookmarks,
  type ConversationPaneProps,
  Greeting,
  type NotebookPaneProps,
  runCombo,
  SettingsDialog,
  Shell,
  type ShellActions,
  type ShellPanes,
  showNotebook,
  showPage,
  showPanel,
  useAppearance,
} from "./features/shell";
import {
  closeWorkspace,
  flushSession,
  openWorkspace,
  previewTabId,
  runtime,
  saveSession,
  session,
  setSession,
  setSettings,
  setTabs,
  settings,
  setWorkspaces,
  tabs,
  workspace,
} from "./lib/app-state";
import type { PageSource, SelectionCapture } from "./lib/contracts";
import { flushAll } from "./lib/flush";
import { call, on } from "./lib/ipc";
import { MenuHost, showToast, ToastHost } from "./ui";

/** Saving replies to a notebook, when the notebook offers it. */
const saving = notebook as unknown as {
  saveToNotebook?: (request: {
    title: string;
    body: string;
    sources: PageSource[];
  }) => Promise<boolean>;
  SaveToNotebook?: Component<{ onShow?: () => void }>;
};

const saveToNotebook = async (request: { title: string; body: string; sources: PageSource[] }) => {
  if (saving.saveToNotebook) return saving.saveToNotebook(request);
  showToast("Saving to a notebook isn't available yet.");
  return false;
};

const keep = async (capture: SelectionCapture | null) => {
  if (!capture) {
    showToast("Select some text on the page first.");
    return;
  }
  // The project may have changed while the page was being read.
  if (capture.tabId !== previewTabId() && !tabs.some((t) => t.id === capture.tabId)) return;
  await notebook.keepSelection(capture);
  showToast(
    capture.truncated ? "Kept the first 20,000 characters in Notebook" : "Kept in Notebook",
    { action: { label: "Show", run: showNotebook } },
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
    setTabs((t) => t.id === id, { pinned });
  },
  keepSelection: async (id) => keep(await call("browser_capture_selection", { id })),
  openWorkspace: async (target) => {
    await Promise.all([flushAll(), stopPreview()]);
    await openWorkspace(target);
  },
  closeWorkspace: async () => {
    await Promise.all([flushAll(), stopPreview()]);
    await closeWorkspace();
    setWorkspaces(await call("workspace_list"));
  },
};

function NotebookPane(props: NotebookPaneProps) {
  return (
    <Show when={workspace()?.id}>
      {(id) => {
        // Spread, so the notebook takes the props it knows about.
        const wiring = {
          get workspaceId() {
            return id();
          },
          get full() {
            return props.full;
          },
          onFull: (full: boolean) => props.onFull(full),
          onOpenUrl: (url: string) => props.onOpenUrl(url),
          onBuild: () => props.onBuild(),
          get openNoteId() {
            return session.openNoteId;
          },
          onOpenNote: (noteId: string | null) => {
            setSession("openNoteId", noteId);
            saveSession();
          },
          onAttach: (attachment: Parameters<typeof addContext>[0]) => {
            if (addContext(attachment)) showPanel("agent");
          },
        };
        return <notebook.Notebook {...wiring} />;
      }}
    </Show>
  );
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
  changes: ReviewPane,
  files: () => <FilesPane onOpen={() => setSession("buildTool", "editor")} />,
  editor: EditorPane,
  terminal: TerminalPane,
};

/** `panes` replaces some of the real ones, for the browser-only preview of the interface. */
export default function App(props: { panes?: Partial<ShellPanes> }) {
  const [ready, setReady] = createSignal(false);
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  useAppearance();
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
  onRevealPage((url, tabId) => showPage(url, tabId, actions));
  onMount(async () => {
    const stops = [
      attachBrowserEvents(),
      attachConversationEvents(),
      on("browser:shortcut", ({ combo }) => void runCombo(combo)),
      on(
        "browser:capture",
        (capture) => void attempt("Couldn't keep that passage", () => keep(capture)),
      ),
      on("file:changed", ({ workspaceId }) => {
        if (workspaceId !== workspace()?.id) return;
        projectChanged();
        void refreshOpenFiles();
      }),
      on("app:closing", () => {
        void Promise.allSettled([flushAll(), flushSession()]).then(() => call("app_quit"));
      }),
    ];
    onCleanup(() => {
      for (const s of stops) void s.then((off) => off());
    });
    await attempt("Couldn't load your projects", async () => {
      const [loaded, projects, repaired] = await Promise.all([
        call("settings_load"),
        call("workspace_list"),
        call("storage_recovery"),
      ]);
      setSettings(loaded);
      setWorkspaces(projects);
      if (repaired) showToast(repaired, { error: true });
      if (import.meta.env.DEV && props.panes && new URLSearchParams(location.search).has("open")) {
        if (projects[0]) await openWorkspace(projects[0]);
      }
    });
    setReady(true);
    requestAnimationFrame(() => void call("app_ready").catch(() => {}));
  });
  const panes = () => ({ ...realPanes, ...props.panes });
  return (
    <>
      <Show when={ready()}>
        <Show
          when={workspace()}
          fallback={<Greeting actions={actions} onSettings={() => setSettingsOpen(true)} />}
        >
          <Shell panes={panes()} actions={actions} onSettings={() => setSettingsOpen(true)} />
        </Show>
        <SettingsDialog open={settingsOpen()} onClose={() => setSettingsOpen(false)} />
        <Show when={workspace() && saving.SaveToNotebook}>
          <Dynamic component={saving.SaveToNotebook} onShow={showNotebook} />
        </Show>
      </Show>
      <MenuHost />
      <ToastHost />
    </>
  );
}
