import { createSignal, onCleanup, onMount, Show } from "solid-js";
import {
  bookmarks,
  Greeting,
  runCombo,
  SettingsDialog,
  Shell,
  type ShellActions,
  type ShellPanes,
  useAppearance,
} from "./features/shell";
import {
  closeWorkspace,
  openWorkspace,
  runtime,
  saveSession,
  session,
  setRuntime,
  setSession,
  setSettings,
  setTabs,
  settings,
  setWorkspaces,
  tabs,
  workspace,
  workspaces,
} from "./lib/app-state";
import { call, on } from "./lib/ipc";
import { MenuHost, ToastHost } from "./ui";

/**
 * TEMPORARY HOST for the shell. The integration owner replaces these actions
 * and supplies the real panes.
 */
const activate = (id: string | null) => {
  setSession("activeTabId", id);
  saveSession();
};

const actions: ShellActions = {
  newTab: async (url = "nagi:newtab") => {
    const here = workspace();
    if (!here) return;
    const tab = await call("tab_create", { workspaceId: here.id, url });
    setTabs(tabs.length, tab);
    activate(tab.id);
  },
  closeTab: async (id) => {
    const at = tabs.findIndex((t) => t.id === id);
    await call("tab_close", { id });
    const next = tabs[at + 1] ?? tabs[at - 1];
    setTabs((all) => all.filter((t) => t.id !== id));
    if (session.activeTabId === id) activate(next?.id ?? null);
  },
  reopenTab: async () => {
    const here = workspace();
    const tab = here && (await call("tab_reopen", { workspaceId: here.id }));
    if (!tab) return;
    setTabs(tabs.length, tab);
    activate(tab.id);
  },
  selectTab: activate,
  navigateInput: async (text, tabId) => {
    const address = /^[a-z]+:\/\//i.test(text)
      ? text
      : /^\S+\.\S+$/.test(text)
        ? `https://${text}`
        : (settings()?.searchUrl ?? "").replace("%s", encodeURIComponent(text));
    if (tabId) await call("browser_navigate", { id: tabId, url: address });
    else await actions.newTab(address);
  },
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
  openWorkspace,
  closeWorkspace: async () => {
    await closeWorkspace();
    setWorkspaces(await call("workspace_list"));
  },
};

export default function App(props: { panes: ShellPanes }) {
  const [ready, setReady] = createSignal(false);
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  useAppearance();
  onMount(async () => {
    const stop = [
      on("browser:tab", (state) => setRuntime(state.id, state)),
      on("browser:shortcut", ({ combo }) => void runCombo(combo)),
    ];
    onCleanup(() => {
      for (const s of stop) void s.then((off) => off());
    });
    try {
      const [loaded, projects] = await Promise.all([call("settings_load"), call("workspace_list")]);
      setSettings(loaded);
      setWorkspaces(projects);
      const open = import.meta.env.DEV && new URLSearchParams(location.search).has("open");
      if (open && workspaces()[0]) await openWorkspace(workspaces()[0] as (typeof projects)[0]);
    } finally {
      setReady(true);
    }
  });
  return (
    <Show when={ready()}>
      <Show
        when={workspace()}
        fallback={<Greeting actions={actions} onSettings={() => setSettingsOpen(true)} />}
      >
        <Shell panes={props.panes} actions={actions} onSettings={() => setSettingsOpen(true)} />
      </Show>
      <SettingsDialog open={settingsOpen()} onClose={() => setSettingsOpen(false)} />
      <MenuHost />
      <ToastHost />
    </Show>
  );
}
