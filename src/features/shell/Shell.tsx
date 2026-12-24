import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import {
  runtime,
  saveSession,
  session,
  setSession,
  tabs,
  workspace,
  workspaces,
} from "../../lib/app-state";
import type { Layout, RightPanel, Shortcut } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { defaultSession } from "../../lib/session";
import {
  Button,
  type Command,
  CommandPalette,
  IconButton,
  type MenuItem,
  openMenu,
  type Segment,
  Segmented,
  Splitter,
  showToast,
} from "../../ui";
import { AddressField } from "./AddressField";
import { attempt, bookmarks, patchPanels, pickFolder, refreshBookmarks } from "./data";
import { NewTab } from "./NewTab";
import {
  canSplit,
  clampSize,
  fitBottom,
  fitColumns,
  fitSplit,
  GUTTER,
  LIMITS,
  largestColumn,
  NARROW,
  splitRange,
} from "./panels";
import { neighbour, sortTabs } from "./reorder";
import { LAYOUTS, Sidebar, tabTitle } from "./Sidebar";
import { bindShortcuts } from "./shortcuts";
import { NEW_TAB, siteName } from "./sites";
import { TrustPrompt } from "./TrustPrompt";
import type { ShellActions, ShellPanes } from "./types";
import {
  buildView,
  type DocumentView,
  focusedSide,
  focusedTabId,
  type NarrowPane,
  narrowPane,
  resetView,
  setBuildView,
  setFocusedSide,
  setNarrowPane,
  showBuildView,
} from "./view";

const DEFAULTS = defaultSession().panels;

const VIEWS: Segment<DocumentView>[] = [
  { value: "browser", label: "Browser" },
  { value: "editor", label: "Editor" },
  { value: "preview", label: "Preview" },
];
const PANELS: { value: Exclude<RightPanel, null>; label: string }[] = [
  { value: "notebook", label: "Notebook" },
  { value: "agent", label: "Assistant" },
  { value: "review", label: "Review" },
];

/** Mounts on first use, then hides instead of unmounting, so work in progress survives. */
function Keep(props: { when: boolean; children: JSX.Element }) {
  const [used, setUsed] = createSignal(false);
  createEffect(() => {
    if (props.when) setUsed(true);
  });
  return (
    <Show when={used()}>
      <div class="sh-keep" hidden={!props.when}>
        {props.children}
      </div>
    </Show>
  );
}

function useSize(get: () => HTMLElement) {
  const [size, setSize] = createSignal({ width: innerWidth, height: innerHeight });
  onMount(() => {
    const el = get();
    const read = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    read();
    const watcher = new ResizeObserver(read);
    watcher.observe(el);
    onCleanup(() => watcher.disconnect());
  });
  return size;
}

export function Shell(props: { panes: ShellPanes; actions: ShellActions; onSettings: () => void }) {
  let body!: HTMLDivElement;
  const size = useSize(() => body);
  const [palette, setPalette] = createSignal(false);
  const [trusting, setTrusting] = createSignal(false);

  createEffect(
    on(
      () => workspace()?.id,
      () => {
        resetView();
        void attempt("Couldn't load bookmarks", refreshBookmarks);
      },
    ),
  );

  const layout = () => session.layout;
  const panels = () => session.panels[session.layout];
  const building = () => layout() === "build";
  const narrow = () => size().width < NARROW;
  const pane = (which: NarrowPane) => narrow() && narrowPane() === which;

  const rightPanel = createMemo<RightPanel>(() => {
    if (!narrow()) return panels().rightPanel;
    const open = narrowPane();
    return open === "notebook" || open === "agent" || open === "review" ? open : null;
  });
  const showRail = () => (narrow() ? narrowPane() === "tabs" : panels().railOpen);
  const showBottom = () =>
    narrow() ? narrowPane() === "terminal" : building() && panels().bottomOpen;
  const showDocument = () => !narrow() || narrowPane() === "document";

  const columns = createMemo(() =>
    fitColumns(
      size().width,
      panels().railOpen ? panels().rail : 0,
      rightPanel() ? panels().right : 0,
    ),
  );
  const documentWidth = () => {
    if (narrow()) return size().width;
    const { rail, right } = columns();
    return size().width - rail - right - (rail ? GUTTER : 0) - (right ? GUTTER : 0);
  };
  const splitOn = () => (building() ? buildView().side !== null : session.splitTabId !== null);
  const showSplit = () => splitOn() && !narrow() && canSplit(documentWidth());
  const split = () => fitSplit(documentWidth(), panels().split);
  const bottom = () => fitBottom(size().height, panels().bottom);

  const sorted = createMemo(() => sortTabs(tabs));
  const tab = createMemo(() => tabs.find((t) => t.id === focusedTabId()));
  const live = () => {
    const id = tab()?.id;
    return id ? runtime[id] : undefined;
  };
  const url = () => live()?.url ?? tab()?.url ?? NEW_TAB;
  const bookmarked = () => bookmarks().some((b) => b.url === url());

  // A closed or doubled tab cannot stay in the second half.
  createEffect(() => {
    const beside = session.splitTabId;
    if (beside && (beside === session.activeTabId || !tabs.some((t) => t.id === beside))) {
      setSession("splitTabId", null);
      saveSession();
    }
  });
  createEffect(() => {
    if (!showSplit()) setFocusedSide("main");
  });

  const revealBrowser = () => {
    if (building()) {
      const { main, side } = buildView();
      if (main !== "browser" && !(side === "browser" && showSplit())) showBuildView("browser");
    }
    setNarrowPane("document");
  };
  const focusAddress = () =>
    requestAnimationFrame(() => document.getElementById("nagi-address")?.focus());

  const selectTab = (id: string) => {
    revealBrowser();
    if (id === session.activeTabId) setFocusedSide("main");
    else if (!building() && id === session.splitTabId) setFocusedSide("side");
    else if (!building() && session.splitTabId && focusedSide() === "side") {
      setSession("splitTabId", id);
      saveSession();
    } else void attempt("Couldn't open that tab", () => props.actions.selectTab(id));
  };
  const newTab = async (to?: string) => {
    revealBrowser();
    setFocusedSide("main");
    await attempt("Couldn't open a new tab", () => props.actions.newTab(to));
    if (!to) focusAddress();
  };
  const openSite = (site: Shortcut) => {
    const open = sorted().find((t) => siteName(runtime[t.id]?.url ?? t.url) === siteName(site.url));
    if (open) selectTab(open.id);
    else void newTab(site.url);
  };
  const navigate = (text: string, id: string | null = focusedTabId()) => {
    revealBrowser();
    void attempt("Couldn't open that address", () => props.actions.navigateInput(text, id));
  };
  const onTab = (what: "back" | "forward" | "reload" | "stop") => {
    const id = focusedTabId();
    if (id && url() !== NEW_TAB)
      void attempt("The page didn't respond", () => props.actions[what](id));
  };
  const toggleBookmark = async () => {
    const id = focusedTabId();
    if (!id) return;
    await attempt("Couldn't change the bookmark", async () => {
      await props.actions.toggleBookmark(id);
      await refreshBookmarks();
    });
  };

  const setLayout = (next: Layout) => {
    setSession("layout", next);
    setNarrowPane("document");
    saveSession();
  };
  const toggleRail = () => patchPanels({ railOpen: !panels().railOpen });
  const togglePanel = (next: Exclude<RightPanel, null>) => {
    if (narrow()) setNarrowPane(narrowPane() === next ? "document" : next);
    else patchPanels({ rightPanel: panels().rightPanel === next ? null : next });
  };
  const toggleTerminal = () => {
    if (narrow()) setNarrowPane(narrowPane() === "terminal" ? "document" : "terminal");
    else patchPanels({ bottomOpen: !panels().bottomOpen });
  };

  const closeSplit = () => {
    if (building()) setBuildView((v) => ({ ...v, side: null }));
    else {
      setSession("splitTabId", null);
      saveSession();
    }
    setFocusedSide("main");
  };
  const toggleSplit = async () => {
    if (splitOn()) {
      closeSplit();
      return;
    }
    if (narrow() || !canSplit(documentWidth())) {
      showToast("Not enough room to split. Widen the window or close a side panel.");
      return;
    }
    if (building()) {
      setBuildView((v) => ({ ...v, side: v.main === "preview" ? "editor" : "preview" }));
      return;
    }
    const main = session.activeTabId;
    const other = [...tabs]
      .filter((t) => t.id !== main)
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0];
    if (other) setSession("splitTabId", other.id);
    else {
      await attempt("Couldn't open a second tab", async () => {
        await props.actions.newTab();
        const opened = session.activeTabId;
        if (main && opened !== main) setSession({ activeTabId: main, splitTabId: opened });
      });
    }
    setFocusedSide("side");
    saveSession();
  };

  /** F6 moves between the main areas, including into a web page. */
  const cycleRegion = (by: 1 | -1, fromPage: boolean) => {
    const all = [...document.querySelectorAll<HTMLElement>("[data-region]")].filter(
      (r) => r.offsetParent !== null,
    );
    const at = fromPage
      ? all.findIndex((r) => r.dataset.region === "document")
      : all.findIndex((r) => r.contains(document.activeElement));
    const next = all[(at + by + all.length) % all.length];
    const page = next?.dataset.page;
    if (page) void call("browser_focus", { id: page }).catch(() => next.focus());
    const target = next?.querySelector<HTMLElement>(
      'input, [contenteditable="true"], textarea, [aria-current="page"], button:not(:disabled)',
    );
    (page ? next : (target ?? next))?.focus();
  };

  const nthTab = (n: number) => {
    const all = sorted();
    const target = n === 9 ? all.at(-1) : all[n - 1];
    if (target) selectTab(target.id);
  };
  const cycleTab = (by: number) => {
    const next = neighbour(sorted(), focusedTabId(), by);
    if (next) selectTab(next);
  };
  const reopen = () =>
    void attempt("Couldn't reopen the last closed tab", () => props.actions.reopenTab());

  onMount(() => {
    onCleanup(
      bindShortcuts({
        tabNumber: nthTab,
        address: () => focusAddress(),
        newTab: () => void newTab(),
        closeTab: () => {
          const id = focusedTabId();
          if (id) void attempt("Couldn't close that tab", () => props.actions.closeTab(id));
        },
        reopenTab: reopen,
        palette: () => setPalette((v) => !v),
        nextTab: () => cycleTab(1),
        previousTab: () => cycleTab(-1),
        reload: () => onTab("reload"),
        back: () => onTab("back"),
        forward: () => onTab("forward"),
        nextRegion: ({ fromPage }) => cycleRegion(1, fromPage),
        previousRegion: ({ fromPage }) => cycleRegion(-1, fromPage),
        split: () => void toggleSplit(),
      }),
    );
  });

  const openFolder = async () => {
    const picked = await pickFolder();
    if (picked) {
      await attempt(`Couldn't open ${picked.name}`, () => props.actions.openWorkspace(picked));
    }
  };
  const closeProject = () =>
    void attempt("Couldn't close the project", () => props.actions.closeWorkspace());

  const commands = (): Command[] => [
    ...sorted().map((t) => ({
      id: t.id,
      group: "Tabs",
      label: tabTitle(t),
      detail: siteName(runtime[t.id]?.url ?? t.url),
      icon: "browse" as const,
      run: () => selectTab(t.id),
    })),
    {
      id: "new",
      group: "Actions",
      label: "New tab",
      icon: "plus",
      keys: "Ctrl+T",
      run: () => void newTab(),
    },
    {
      id: "reopen",
      group: "Actions",
      label: "Reopen closed tab",
      icon: "reload",
      keys: "Ctrl+Shift+T",
      run: reopen,
    },
    {
      id: "split",
      group: "Actions",
      label: splitOn() ? "Close split view" : "Split view",
      icon: "split",
      keys: "Ctrl+\\",
      run: () => void toggleSplit(),
    },
    ...(live()
      ? [
          {
            id: "keep",
            group: "Actions",
            label: "Keep selection in Notebook",
            icon: "notebook" as const,
            run: () => {
              const id = focusedTabId();
              if (id)
                void attempt("Couldn't keep that passage", () => props.actions.keepSelection(id));
            },
          },
        ]
      : []),
    ...PANELS.filter((p) => p.value !== "review" || building()).map((p) => ({
      id: p.value,
      group: "Actions",
      label:
        rightPanel() === p.value
          ? `Hide ${p.label.toLowerCase()}`
          : `Show ${p.label.toLowerCase()}`,
      icon: p.value,
      run: () => togglePanel(p.value),
    })),
    ...(building()
      ? [
          {
            id: "terminal",
            group: "Actions",
            label: showBottom() ? "Hide terminal" : "Show terminal",
            icon: "terminal" as const,
            run: toggleTerminal,
          },
        ]
      : []),
    ...LAYOUTS.filter((l) => l.value !== layout()).map((l) => ({
      id: l.value,
      group: "Actions",
      label: `Switch to ${l.label}`,
      icon: l.icon,
      run: () => setLayout(l.value),
    })),
    {
      id: "settings",
      group: "Actions",
      label: "Settings",
      icon: "settings",
      run: () => props.onSettings(),
    },
    {
      id: "open",
      group: "Projects",
      label: "Open folder…",
      icon: "folder",
      run: () => void openFolder(),
    },
    { id: "close", group: "Projects", label: "Close project", icon: "home", run: closeProject },
    ...workspaces()
      .filter((w) => w.id !== workspace()?.id)
      .map((w) => ({
        id: w.id,
        group: "Projects",
        label: w.name,
        detail: w.path ?? undefined,
        icon: "folder" as const,
        run: () => void attempt(`Couldn't open ${w.name}`, () => props.actions.openWorkspace(w)),
      })),
    ...bookmarks().map((b) => ({
      id: b.id,
      group: "Bookmarks",
      label: b.title || siteName(b.url),
      detail: siteName(b.url),
      icon: "star" as const,
      run: () => void newTab(b.url),
    })),
  ];

  const more = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const items: MenuItem[] = [
      {
        label: "Search commands",
        icon: "search",
        hint: "Ctrl+K",
        onSelect: () => setPalette(true),
      },
      { label: "Reopen closed tab", hint: "Ctrl+Shift+T", onSelect: reopen },
      "separator",
      { heading: "Layout" },
      ...LAYOUTS.map((l) => ({
        label: l.label,
        icon: l.icon,
        checked: l.value === layout(),
        onSelect: () => setLayout(l.value),
      })),
      "separator",
      { label: "Close project", icon: "home", onSelect: closeProject },
      { label: "Settings", icon: "settings", onSelect: () => props.onSettings() },
    ];
    openMenu(e.currentTarget, "More", items, "end");
  };

  /** Shown in place of a tool that could run project code before it is trusted. */
  const Guarded = (p: { what: string; pane: Component }) => (
    <Show
      when={workspace()?.trusted}
      fallback={
        <div class="sh-gate">
          <Show
            when={workspace()?.path}
            fallback={<p>This project has no folder, so {p.what} has nothing to work with.</p>}
          >
            <p>{`Trust this project to use ${p.what}. It can run code from the project's folder.`}</p>
            <Button icon="shield" onClick={() => setTrusting(true)}>
              Review and trust…
            </Button>
          </Show>
        </div>
      }
    >
      <p.pane />
    </Show>
  );

  const BrowserView = (p: { id: string | null }) => (
    <Show when={(p.id && (runtime[p.id]?.url ?? tabs.find((t) => t.id === p.id)?.url)) || NEW_TAB}>
      {(shown) => (
        <Show
          when={p.id && shown() !== NEW_TAB}
          fallback={<NewTab onNavigate={(text) => navigate(text, p.id)} />}
        >
          <props.panes.browser tabId={p.id as string} />
        </Show>
      )}
    </Show>
  );

  const Half = (p: { side: "main" | "side" }) => {
    const view = (): DocumentView => (building() ? (buildView()[p.side] ?? "browser") : "browser");
    const id = () => (building() || p.side === "main" ? session.activeTabId : session.splitTabId);
    const shownTab = () => tabs.find((t) => t.id === id());
    const page = () => {
      const t = shownTab();
      return view() === "browser" && t && (runtime[t.id]?.url ?? t.url) !== NEW_TAB
        ? t.id
        : undefined;
    };
    const setView = (next: DocumentView) => {
      const other = p.side === "main" ? "side" : "main";
      setBuildView((v) => ({
        ...v,
        [p.side]: next,
        ...(v[other] === next ? { [other]: v[p.side] } : {}),
      }));
    };
    return (
      <section
        class="sh-half"
        data-region="document"
        data-page={page()}
        data-controlled={showSplit() && !building() && focusedSide() === p.side ? "" : undefined}
        tabIndex={-1}
        aria-label={building() ? VIEWS.find((v) => v.value === view())?.label : "Page"}
        style={
          showSplit() ? { flex: `${p.side === "main" ? split() : 1 - split()} 1 0` } : undefined
        }
      >
        <Show when={building() || showSplit()}>
          <header class="sh-half-bar">
            <Show
              when={building()}
              fallback={
                <button
                  type="button"
                  class="sh-half-title"
                  aria-pressed={focusedSide() === p.side}
                  title="Use the toolbar with this page"
                  onClick={() => setFocusedSide(p.side)}
                >
                  <Show when={shownTab()}>{(t) => tabTitle(t())}</Show>
                </button>
              }
            >
              <Segmented
                look="text"
                label={p.side === "main" ? "Main view" : "Second view"}
                value={view()}
                options={VIEWS}
                onChange={setView}
              />
            </Show>
            <Show when={p.side === "side"}>
              <IconButton
                icon="close"
                size={14}
                label="Close split view"
                keys="Ctrl+\"
                onClick={closeSplit}
              />
            </Show>
          </header>
        </Show>
        <div class="sh-half-body">
          {/* Native surfaces leave the page when hidden. The editor stays, to keep its undo history. */}
          <Show when={showDocument() && view() === "browser"}>
            <BrowserView id={id()} />
          </Show>
          <Show when={showDocument() && view() === "preview"}>
            <Guarded what="the preview" pane={props.panes.preview} />
          </Show>
          <Keep when={showDocument() && view() === "editor"}>
            <props.panes.editor />
          </Keep>
        </div>
      </section>
    );
  };

  const switcher = (): Segment<NarrowPane>[] => [
    { value: "tabs", label: building() ? "Tabs and files" : "Tabs", icon: "rail" },
    {
      value: "document",
      label: building() ? "Work" : "Page",
      icon: building() ? "build" : "browse",
    },
    { value: "notebook", label: "Notebook", icon: "notebook" },
    { value: "agent", label: "Assistant", icon: "agent" },
    ...(building()
      ? ([
          { value: "review", label: "Review", icon: "review" },
          { value: "terminal", label: "Terminal", icon: "terminal" },
        ] as const)
      : []),
  ];

  return (
    <div class="sh" data-layout={layout()} data-narrow={narrow() ? "" : undefined}>
      <header class="sh-toolbar" data-region="toolbar">
        <div class="sh-tools">
          <Show when={!narrow()}>
            <IconButton
              icon="rail"
              label={panels().railOpen ? "Hide sidebar" : "Show sidebar"}
              aria-expanded={panels().railOpen}
              aria-controls="nagi-rail"
              onClick={toggleRail}
            />
          </Show>
          <IconButton
            icon="back"
            label="Back"
            keys="Alt+Left"
            disabled={!live()?.canGoBack}
            onClick={() => onTab("back")}
          />
          <IconButton
            icon="forward"
            label="Forward"
            keys="Alt+Right"
            disabled={!live()?.canGoForward}
            onClick={() => onTab("forward")}
          />
          <Show
            when={live()?.loading}
            fallback={
              <IconButton
                icon="reload"
                label="Reload"
                keys="Ctrl+R"
                disabled={url() === NEW_TAB}
                onClick={() => onTab("reload")}
              />
            }
          >
            <IconButton icon="close" label="Stop loading" onClick={() => onTab("stop")} />
          </Show>
        </div>
        <AddressField
          tab={tab()}
          runtime={live()}
          bookmarked={bookmarked()}
          onSubmit={(text) => navigate(text)}
          onSelectTab={selectTab}
          onToggleBookmark={() => void toggleBookmark()}
        />
        <div class="sh-tools" data-end>
          <Show when={!narrow()}>
            <IconButton
              icon="split"
              label={splitOn() ? "Close split view" : "Split view"}
              keys="Ctrl+\"
              pressed={splitOn()}
              onClick={() => void toggleSplit()}
            />
            <IconButton
              icon="notebook"
              label="Notebook"
              pressed={rightPanel() === "notebook"}
              onClick={() => togglePanel("notebook")}
            />
            <IconButton
              icon="agent"
              label="Assistant"
              pressed={rightPanel() === "agent"}
              onClick={() => togglePanel("agent")}
            />
            <Show when={building()}>
              <IconButton
                icon="review"
                label="Review changes"
                pressed={rightPanel() === "review"}
                onClick={() => togglePanel("review")}
              />
              <IconButton
                icon="terminal"
                label="Terminal"
                pressed={showBottom()}
                onClick={toggleTerminal}
              />
            </Show>
          </Show>
          <IconButton icon="more" label="More" aria-haspopup="menu" onClick={more} />
        </div>
      </header>

      <div class="sh-body" ref={body}>
        <Show when={showRail()}>
          <Sidebar
            width={narrow() ? null : columns().rail}
            actions={props.actions}
            files={<props.panes.files />}
            onSelectTab={selectTab}
            onNewTab={() => void newTab()}
            onOpenSite={openSite}
            onLayout={setLayout}
            onTrust={() => setTrusting(true)}
          />
        </Show>
        <Show when={showRail() && !narrow()}>
          <Splitter
            label="Sidebar width"
            controls="nagi-rail"
            orientation="vertical"
            value={columns().rail}
            min={LIMITS.rail[0]}
            max={largestColumn("rail", size().width, columns().right)}
            onInput={(v) => patchPanels({ rail: clampSize("rail", v) }, false)}
            onCommit={saveSession}
            onReset={() => patchPanels({ rail: DEFAULTS[layout()].rail })}
          />
        </Show>

        <div class="sh-center" hidden={!showDocument() && !showBottom()}>
          <div class="sh-documents" hidden={!showDocument()}>
            <Half side="main" />
            <Show when={showSplit()}>
              <Splitter
                label="Split position"
                orientation="vertical"
                value={split()}
                min={splitRange(documentWidth())[0]}
                max={splitRange(documentWidth())[1]}
                scale={documentWidth()}
                onInput={(v) => patchPanels({ split: clampSize("split", v) }, false)}
                onCommit={saveSession}
                onReset={() => patchPanels({ split: DEFAULTS[layout()].split })}
              />
              <Half side="side" />
            </Show>
          </div>
          <Show when={showBottom() && !narrow()}>
            <Splitter
              label="Terminal height"
              controls="nagi-terminal"
              orientation="horizontal"
              invert
              value={bottom()}
              min={LIMITS.bottom[0]}
              max={fitBottom(size().height, LIMITS.bottom[1])}
              onInput={(v) => patchPanels({ bottom: clampSize("bottom", v) }, false)}
              onCommit={saveSession}
              onReset={() => patchPanels({ bottom: DEFAULTS[layout()].bottom })}
            />
          </Show>
          <Keep when={showBottom()}>
            <section
              id="nagi-terminal"
              class="sh-bottom"
              aria-label="Terminal"
              data-region="terminal"
              tabIndex={-1}
              style={pane("terminal") ? undefined : { height: `${bottom()}px` }}
            >
              <header class="sh-panel-bar">
                <h2>Terminal</h2>
                <Show when={!narrow()}>
                  <IconButton
                    icon="close"
                    size={14}
                    label="Hide terminal"
                    onClick={toggleTerminal}
                  />
                </Show>
              </header>
              <div class="sh-panel-body">
                <Guarded what="the terminal" pane={props.panes.terminal} />
              </div>
            </section>
          </Keep>
        </div>

        <Show when={rightPanel() && !narrow()}>
          <Splitter
            label="Side panel width"
            controls="nagi-panel"
            orientation="vertical"
            invert
            value={columns().right}
            min={LIMITS.right[0]}
            max={largestColumn("right", size().width, columns().rail)}
            onInput={(v) => patchPanels({ right: clampSize("right", v) }, false)}
            onCommit={saveSession}
            onReset={() => patchPanels({ right: DEFAULTS[layout()].right })}
          />
        </Show>
        <aside
          id="nagi-panel"
          class="sh-right"
          hidden={!rightPanel()}
          aria-label={PANELS.find((p) => p.value === rightPanel())?.label}
          data-region="panel"
          tabIndex={-1}
          style={narrow() ? undefined : { width: `${columns().right}px` }}
        >
          <Show when={!narrow()}>
            <header class="sh-panel-bar">
              <h2>{PANELS.find((p) => p.value === rightPanel())?.label}</h2>
              <IconButton
                icon="close"
                size={14}
                label="Hide panel"
                onClick={() => patchPanels({ rightPanel: null })}
              />
            </header>
          </Show>
          <div class="sh-panel-body">
            <Keep when={rightPanel() === "notebook"}>
              <props.panes.notebook />
            </Keep>
            <Keep when={rightPanel() === "agent"}>
              <Guarded what="the assistant" pane={props.panes.agent} />
            </Keep>
            <Keep when={rightPanel() === "review"}>
              <Guarded what="Review" pane={props.panes.review} />
            </Keep>
          </div>
        </aside>
      </div>

      <Show when={narrow()}>
        <nav class="sh-switcher" aria-label="Panes" data-region="switcher">
          <Segmented
            look="float"
            stacked
            label="Pane"
            value={narrowPane()}
            options={switcher()}
            onChange={setNarrowPane}
          />
        </nav>
      </Show>

      <CommandPalette
        open={palette()}
        commands={commands()}
        fallback={(query) => ({
          id: "search",
          group: "Web",
          label: `Search for “${query}”`,
          icon: "search",
          run: () => navigate(query),
        })}
        onClose={() => setPalette(false)}
      />
      <TrustPrompt open={trusting()} workspace={workspace()} onClose={() => setTrusting(false)} />
    </div>
  );
}
