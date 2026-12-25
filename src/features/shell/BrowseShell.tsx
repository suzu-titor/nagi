import { createEffect, createMemo, createSignal, on, Show } from "solid-js";
import { runtime, saveSession, session, setSession, tabs } from "../../lib/app-state";
import type { RightPanel } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { defaultSession } from "../../lib/session";
import {
  IconButton,
  type MenuItem,
  modalOpen,
  openMenu,
  panelMotion,
  play,
  reducedMotion,
  type Segment,
  Segmented,
  Splitter,
  showToast,
  useAppear,
} from "../../ui";
import { apps, setShown } from "../apps";
import { openFind } from "../browser/find";
import { zoomed, zoomOf, zoomPage } from "../browser/zoom";
import { conversation, threadId } from "../conversation";
import { NewTab } from "../newtab";
import type { ShellController } from "./controller";
import { attempt, patchPanels } from "./data";
import { EdgeRail } from "./EdgeRail";
import { LAYOUTS } from "./layouts";
import { askMove, canMove } from "./move";
import { goToLayout, previewProposal, showPage } from "./navigate";
import {
  canSplit,
  clampSize,
  fitColumns,
  fitSplit,
  GUTTER,
  LIMITS,
  largestColumn,
  NARROW,
  splitRange,
} from "./panels";
import { Keep, useSize } from "./parts";
import { Sidebar } from "./Sidebar";
import { keysOf } from "./shortcuts";
import { NEW_TAB } from "./sites";
import { TabStrip } from "./TabList";
import { Toolbar } from "./Toolbar";
import { tabTitle } from "./tab-title";
import type { ShellPanes } from "./types";
import {
  arrangement,
  focusedSide,
  focusedTabId,
  type NarrowPane,
  narrowPane,
  peek,
  setFocusedSide,
  setNarrowPane,
  setPeek,
  setSidePanel,
  sidePanel,
  studying,
  uncoverPage,
} from "./view";
import { pageFullscreen } from "./window-frame";
import { isBrowsing } from "./workspaces";

const DEFAULTS = defaultSession().panels;
/** From this width the tabs and a side panel fit beside a page. */
const BOTH_SIDES = 1084;
/** A kept text reflows and its list is half the work, so Research holds on to both for longer. */
const BOTH_SIDES_READING = 924;
const PANEL_NAMES = { notebook: "Notebook", agent: "Ask Nagi" } as const;

/** Browse and Research: the toolbar, tabs, the page and whatever sits beside it. */
export function BrowseShell(props: { shell: ShellController; panes: ShellPanes; shown: boolean }) {
  let body!: HTMLDivElement;
  const size = useSize(() => body);
  const panels = () => props.shell.panels();
  const narrow = () => size().width < NARROW;
  const layout = () => session.layout;
  const side = () => arrangement().sidebar;
  const mirrored = () => side() === "right";
  /** A compact sidebar takes no room: it comes out over the page when asked. */
  const compact = () => arrangement().compact && !narrow();
  const tabsAbove = () => arrangement().tabs === "top" && !narrow();
  /** Halves of a split one above the other, not side by side. */
  const rows = () => arrangement().split === "rows" && !narrow();

  const rightPanel = createMemo<RightPanel>(() => {
    if (!props.shown) return null;
    if (!narrow()) return sidePanel();
    const open = narrowPane();
    return open === "notebook" || open === "agent" ? open : null;
  });
  /**
   * A small window has room for the page and one side. The tabs step aside while
   * a panel is open, and come back with it closed or when asked for.
   */
  const reading = () => studying() && session.research.id !== null;
  const tight = () =>
    !narrow() && !!rightPanel() && size().width < (reading() ? BOTH_SIDES_READING : BOTH_SIDES);
  const [railAnyway, setRailAnyway] = createSignal(false);
  createEffect(() => {
    if (!tight()) setRailAnyway(false);
  });
  const railOpen = () => panels().railOpen && (!tight() || railAnyway());
  const showRail = () =>
    props.shown && (narrow() ? narrowPane() === "tabs" : !compact() && railOpen());
  /** The sidebar's share of the width. A compact one only ever lies over it. */
  const railWidth = () => (compact() ? 0 : panels().rail);
  props.shell.rail.isOpen = railOpen;
  props.shell.side.shown = rightPanel;
  props.shell.rail.toggle = () => {
    if (tight() && panels().railOpen) setRailAnyway((v) => !v);
    else {
      patchPanels({ railOpen: !panels().railOpen });
      setRailAnyway(true);
    }
  };
  /** The notebook covers the page, which stays exactly as it was underneath. */
  const covered = () => !narrow() && rightPanel() === "notebook" && session.notebookFull;
  const showDocument = () =>
    props.shown &&
    !covered() &&
    (!narrow() || narrowPane() === "document" || narrowPane() === "tool");

  const columns = createMemo(() =>
    fitColumns(size().width, railOpen() ? railWidth() : 0, rightPanel() ? panels().right : 0),
  );
  const documentWidth = () => {
    if (narrow()) return size().width;
    const { rail, right } = columns();
    const gutters = (rail ? GUTTER : 0) + (right ? GUTTER : 0);
    return size().width - rail - right - gutters;
  };
  /** The length a split divides. */
  const documentLength = () => (rows() ? size().height : documentWidth());
  let aside!: HTMLElement;
  const slides = () => props.shown && !narrow();
  panelMotion({
    open: () => !!showRail(),
    active: slides,
    el: () => body?.querySelector<HTMLElement>(":scope > .sb"),
    get edge() {
      return side();
    },
  });
  panelMotion({
    open: () => !!rightPanel(),
    active: slides,
    el: () => aside,
    get edge() {
      return mirrored() ? ("left" as const) : ("right" as const);
    },
  });

  useAppear(() => aside.querySelectorAll(".cv-scroll"), threadId);
  // The notebook grows over the page from where it lies beside it.
  createEffect(
    on(
      covered,
      (full, before) => {
        if (!full || before !== false || !aside || reducedMotion()) return;
        const from = Math.max(0, aside.clientWidth - columns().right);
        const cut = mirrored() ? `0 ${from}px 0 0` : `0 0 0 ${from}px`;
        const round = getComputedStyle(aside).borderTopLeftRadius;
        play(
          aside,
          [{ clipPath: `inset(${cut} round ${round})` }, { clipPath: `inset(0 round ${round})` }],
          "--t-side",
        );
      },
      { defer: true },
    ),
  );

  const splitOn = () => session.splitTabId !== null;
  const showSplit = () => splitOn() && !narrow() && canSplit(documentLength());
  const split = () => fitSplit(documentLength(), panels().split);

  const conversationTitle = () => conversation.open?.thread.title ?? "New conversation";
  /** The page a question would be about, if one is on screen. */
  const pageId = () => (props.shell.url() === NEW_TAB ? null : focusedTabId());

  // A closed or doubled tab cannot stay in the second half.
  createEffect(() => {
    const beside = session.splitTabId;
    if (beside && (beside === session.activeTabId || !tabs.some((t) => t.id === beside))) {
      setSession("splitTabId", null);
      saveSession();
    }
  });
  createEffect(() => {
    if (props.shown && !showSplit()) setFocusedSide("main");
  });

  const closeSplit = () => {
    setSession("splitTabId", null);
    saveSession();
    setFocusedSide("main");
  };
  const toggleSplit = async () => {
    if (studying()) {
      uncoverPage();
      if (splitOn()) return;
    }
    if (splitOn()) {
      closeSplit();
      return;
    }
    if (narrow() || !canSplit(documentLength())) {
      showToast(
        rows()
          ? "Not enough room to split. Make the window taller."
          : "Not enough room to split. Widen the window or close a side panel.",
      );
      return;
    }
    const main = session.activeTabId;
    const other = [...tabs]
      .filter((t) => t.id !== main)
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0];
    if (other) setSession("splitTabId", other.id);
    else {
      await attempt("Couldn't open a second tab", async () => {
        await props.shell.actions.newTab();
        const opened = session.activeTabId;
        if (main && opened !== main) setSession({ activeTabId: main, splitTabId: opened });
      });
    }
    setFocusedSide("side");
    saveSession();
  };
  props.shell.split.isOn = splitOn;
  props.shell.split.toggle = () => void toggleSplit();

  const togglePanel = (next: Exclude<RightPanel, null>) => {
    if (narrow()) setNarrowPane(narrowPane() === next ? "document" : next);
    else setSidePanel(sidePanel() === next ? null : next);
  };
  const closePanel = () => {
    setNarrowPane("document");
    setSidePanel(null);
  };
  const toggleAsk = () => {
    if (rightPanel() === "agent") closePanel();
    else props.shell.askNagi();
  };

  /** Puts the reader back where they were: in the page, or where the page would be. */
  const focusPage = () => {
    const id = pageId();
    const region = () => body.querySelector<HTMLElement>('[data-region="document"]');
    if (id) void call("browser_focus", { id }).catch(() => region()?.focus());
    else requestAnimationFrame(() => region()?.focus());
  };
  const onPanelKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || rightPanel() !== "agent" || modalOpen()) return;
    if ((e.target as Element).closest("dialog, .ui-menu")) return;
    e.preventDefault();
    closePanel();
    focusPage();
  };

  /** What can be done with the page on screen, if there is one. */
  const pageTools = (): MenuItem[] => {
    const id = pageId();
    if (!id) return [];
    return [
      "separator",
      {
        label: "Find in page",
        icon: "search",
        hint: keysOf("find"),
        onSelect: () => openFind(id),
      },
      { heading: `Zoom, ${zoomOf(id)}` },
      { label: "Zoom in", hint: keysOf("zoomIn"), onSelect: () => zoomPage("in", id) },
      { label: "Zoom out", hint: keysOf("zoomOut"), onSelect: () => zoomPage("out", id) },
      {
        label: "Reset zoom",
        hint: keysOf("zoomReset"),
        disabled: !zoomed(id),
        onSelect: () => zoomPage("reset", id),
      },
    ];
  };

  const openUrl = (url: string) =>
    void attempt("Couldn't open that page", () => showPage(url, null, props.shell.actions));
  const more = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const items: MenuItem[] = [
      {
        label: "Search commands",
        icon: "search",
        hint: keysOf("palette"),
        onSelect: () => props.shell.setPalette(true),
      },
      { label: "Reopen closed tab", hint: keysOf("reopenTab"), onSelect: props.shell.reopenTab },
      ...pageTools(),
      "separator",
      { heading: "Layout" },
      ...LAYOUTS.map((l) => ({
        label: l.label,
        icon: l.icon,
        checked: l.value === layout(),
        onSelect: () => goToLayout(l.value),
      })),
      "separator",
      {
        label: isBrowsing(props.shell.project()) ? "Go to the start screen" : "Close project",
        icon: "home",
        onSelect: props.shell.closeProject,
      },
      {
        label: apps().shown ? "Hide app rail" : "Show app rail",
        icon: "rail",
        hint: "Ctrl+Alt+0",
        onSelect: () => setShown(!apps().shown),
      },
      { label: "Settings", icon: "settings", onSelect: props.shell.openSettings },
    ];
    openMenu(e.currentTarget, "More", items, "end");
  };

  /** Only a conversation without a project has somewhere to go. */
  const talkMenu = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(
      e.currentTarget,
      "This conversation",
      [
        { label: "Move to a project…", icon: "folder", onSelect: () => askMove() },
        { label: "Continue in Build", icon: "build", onSelect: props.shell.page.continueInBuild },
      ],
      "end",
    );

  const BrowserView = (p: { id: string | null }) => (
    <Show when={(p.id && (runtime[p.id]?.url ?? tabs.find((t) => t.id === p.id)?.url)) || NEW_TAB}>
      {(shown) => (
        <Show
          when={p.id && shown() !== NEW_TAB}
          fallback={<NewTab shell={props.shell} tabId={p.id} />}
        >
          <props.panes.browser tabId={p.id as string} />
        </Show>
      )}
    </Show>
  );

  const Half = (p: { side: "main" | "side" }) => {
    const id = () => (p.side === "main" ? session.activeTabId : session.splitTabId);
    const shownTab = () => tabs.find((t) => t.id === id());
    const page = () => {
      const t = shownTab();
      return t && (runtime[t.id]?.url ?? t.url) !== NEW_TAB ? t.id : undefined;
    };
    return (
      <section
        class="sh-half sheet"
        data-region="document"
        data-page={page()}
        data-filling={page() && page() === pageFullscreen() ? "" : undefined}
        data-controlled={showSplit() && focusedSide() === p.side ? "" : undefined}
        tabIndex={-1}
        aria-label="Page"
        style={
          showSplit() ? { flex: `${p.side === "main" ? split() : 1 - split()} 1 0` } : undefined
        }
      >
        <Show when={showSplit()}>
          <header class="sh-half-bar">
            <button
              type="button"
              class="sh-half-title"
              aria-pressed={focusedSide() === p.side}
              title="Use the toolbar with this page"
              onClick={() => setFocusedSide(p.side)}
            >
              <Show when={shownTab()}>{(t) => tabTitle(t())}</Show>
            </button>
            <Show when={p.side === "side"}>
              <IconButton
                icon="close"
                size={14}
                label="Close split view"
                keys={keysOf("split")}
                onClick={closeSplit}
              />
            </Show>
          </header>
        </Show>
        <div class="sh-half-body">
          {/* Native surfaces leave the page when hidden. */}
          <Show when={showDocument() && !studying()}>
            <BrowserView id={id()} />
          </Show>
        </div>
      </section>
    );
  };

  const switcher = (): Segment<NarrowPane>[] => [
    { value: "tabs", label: "Tabs", icon: "rail" },
    { value: "document", label: "Page", icon: "browse" },
    { value: "notebook", label: "Notebook", icon: "notebook" },
    { value: "agent", label: "Ask Nagi", icon: "agent" },
  ];

  return (
    <>
      <Show when={props.shown}>
        <Toolbar
          shell={props.shell}
          narrow={narrow()}
          railOpen={compact() ? peek() !== null : railOpen()}
          splitOn={splitOn()}
          panel={rightPanel()}
          onSplit={() => void toggleSplit()}
          onNotebook={() => togglePanel("notebook")}
          onAsk={toggleAsk}
          onMore={more}
        />
      </Show>
      <Show when={props.shown && tabsAbove()}>
        <TabStrip
          onSelect={props.shell.selectTab}
          onNewTab={() => void props.shell.newTab()}
          actions={props.shell.actions}
        />
      </Show>

      {/* A research desk can take this body's place. */}
      <div class="sh-body" ref={body}>
        <Show when={props.shown && compact()}>
          <EdgeRail side={side()} width={clampSize("rail", panels().rail)}>
            <Sidebar
              width={null}
              tabsAbove={tabsAbove()}
              actions={props.shell.actions}
              onSelectTab={(id) => {
                setPeek(null);
                props.shell.selectTab(id);
              }}
              onNewTab={() => {
                setPeek(null);
                void props.shell.newTab();
              }}
              onOpenSite={(site) => {
                setPeek(null);
                props.shell.openSite(site);
              }}
              onLayout={goToLayout}
              onTrust={props.shell.askTrust}
              onOpenProject={() => void props.shell.openFolder()}
            />
          </EdgeRail>
        </Show>
        <Show when={showRail()}>
          <Sidebar
            width={narrow() ? null : columns().rail}
            tabsAbove={tabsAbove()}
            actions={props.shell.actions}
            onSelectTab={props.shell.selectTab}
            onNewTab={() => void props.shell.newTab()}
            onOpenSite={props.shell.openSite}
            onLayout={goToLayout}
            onTrust={props.shell.askTrust}
            onOpenProject={() => void props.shell.openFolder()}
            research={layout() === "research" ? props.panes.researchList : undefined}
          />
        </Show>
        <Show when={showRail() && !narrow()}>
          <Splitter
            label="Sidebar width"
            controls="nagi-rail"
            orientation="vertical"
            invert={mirrored()}
            value={columns().rail}
            min={LIMITS.rail[0]}
            max={largestColumn("rail", size().width, columns().right)}
            onInput={(v) => patchPanels({ rail: clampSize("rail", v) }, false)}
            onCommit={saveSession}
            onReset={() => patchPanels({ rail: DEFAULTS[layout()].rail })}
          />
        </Show>

        <div class="sh-center" hidden={!showDocument()}>
          {/* Research's own work, where the page would be. */}
          <Show when={props.shown && studying()}>
            <div class="sh-documents">
              <section
                class="sh-half sheet"
                data-region="document"
                tabIndex={-1}
                aria-label="Research"
              >
                <div class="sh-half-body">
                  <props.panes.research onBuild={props.shell.continueInBuild} />
                </div>
              </section>
            </div>
          </Show>
          <div class="sh-documents" hidden={studying()} data-rows={rows() ? "" : undefined}>
            <Half side="main" />
            <Show when={showSplit()}>
              <Splitter
                label="Split position"
                orientation={rows() ? "horizontal" : "vertical"}
                value={split()}
                min={splitRange(documentLength())[0]}
                max={splitRange(documentLength())[1]}
                scale={documentLength()}
                onInput={(v) => patchPanels({ split: clampSize("split", v) }, false)}
                onCommit={saveSession}
                onReset={() => patchPanels({ split: DEFAULTS[layout()].split })}
              />
              <Half side="side" />
            </Show>
          </div>
        </div>

        <Show when={rightPanel() && !narrow() && !covered()}>
          <Splitter
            label="Side panel width"
            controls="nagi-panel"
            orientation="vertical"
            invert={!mirrored()}
            value={columns().right}
            min={LIMITS.right[0]}
            max={largestColumn("right", size().width, columns().rail)}
            onInput={(v) => patchPanels({ right: clampSize("right", v) }, false)}
            onCommit={saveSession}
            onReset={() => patchPanels({ right: DEFAULTS[layout()].right })}
          />
        </Show>
        <aside
          ref={aside}
          id={props.shown ? "nagi-panel" : undefined}
          class="sh-right sheet"
          hidden={!rightPanel()}
          data-full={covered() ? "" : undefined}
          aria-label={PANEL_NAMES[rightPanel() ?? "notebook"]}
          data-region="panel"
          tabIndex={-1}
          style={narrow() || covered() ? undefined : { width: `${columns().right}px` }}
          onKeyDown={onPanelKey}
        >
          <Show when={rightPanel() === "agent"}>
            <header class="sh-panel-bar" data-talk>
              <h2 title={conversationTitle()}>{conversationTitle()}</h2>
              <IconButton
                icon="plus"
                label="New conversation"
                onClick={() => void props.shell.newTalk()}
              />
              <Show when={canMove()}>
                <IconButton
                  icon="more"
                  label="More for this conversation"
                  aria-haspopup="menu"
                  onClick={talkMenu}
                />
              </Show>
              <Show when={!narrow()}>
                <IconButton icon="close" size={14} label="Close Ask Nagi" onClick={closePanel} />
              </Show>
            </header>
          </Show>
          <div class="sh-panel-body">
            <Keep when={rightPanel() === "notebook"}>
              <props.panes.notebook
                full={covered()}
                onFull={(full) => {
                  setSession("notebookFull", full);
                  saveSession();
                }}
                onClose={narrow() || covered() ? undefined : closePanel}
                onOpenUrl={openUrl}
                onBuild={props.shell.continueInBuild}
              />
            </Keep>
            {/* One conversation is on screen at a time: Build has its own. */}
            <Show when={props.shown}>
              <Keep when={rightPanel() === "agent"}>
                <props.panes.conversation
                  compact
                  pageId={pageId()}
                  onOpenUrl={openUrl}
                  onTrust={props.shell.askTrust}
                  onBuild={props.shell.continueInBuild}
                  onPreview={previewProposal}
                />
              </Keep>
            </Show>
          </div>
        </aside>
      </div>

      <Show when={props.shown && narrow()}>
        <nav class="sh-switcher" aria-label="Panes" data-region="switcher">
          <Segmented
            look="float"
            stacked
            label="Pane"
            value={narrowPane() === "tool" ? "document" : narrowPane()}
            options={switcher()}
            onChange={setNarrowPane}
          />
        </nav>
      </Show>
    </>
  );
}
