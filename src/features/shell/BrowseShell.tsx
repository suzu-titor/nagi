import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  For,
  type JSX,
  on,
  Show,
} from "solid-js";
import { runtime, saveSession, session, setSession, settings, tabs } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { type Side, sidebarSide } from "../../lib/prefs/frame";
import { defaultSession } from "../../lib/session";
import { isAway, isMain, tabsOnly } from "../../lib/windows";
import {
  Button,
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
import { apps, panel, setShown } from "../apps";
import { openFind } from "../browser/find";
import { isUp } from "../browser/places";
import { paperItems } from "../browser/trail";
import { zoomed, zoomOf, zoomPage } from "../browser/zoom";
import { threadId } from "../conversation";
import { incognitoItem } from "../incognito/open";
import { NewTab } from "../newtab";
import { managerName, openManager } from "../passwords/manager";
import { Player } from "../player/Player";
import { openSettings } from "../settings/state";
import { userMenu } from "../users/state";
import { ModeSwitch, modeItems } from "../windows/ModeSwitch";
import type { ShellController } from "./controller";
import { attempt, patchPanels, saveSection } from "./data";
import { EdgeRail } from "./EdgeRail";
import { giveBack } from "./give-back";
import { LAYOUTS } from "./layouts";
import { noteItem } from "./NoteButton";
import { goToLayout, previewProposal, showPage } from "./navigate";
import {
  canSplit,
  clampSize,
  fitSplit,
  LIMITS,
  largestColumn,
  NARROW,
  type PanelName,
  planColumns,
  railGap,
  splitRange,
} from "./panels";
import { Keep, useSize } from "./parts";
import { Sidebar } from "./Sidebar";
import { keysOf } from "./shortcuts";
import { NEW_TAB } from "./sites";
import { TabStrip } from "./TabStrip";
import { TalkHead } from "./TalkHead";
import { Toolbar } from "./Toolbar";
import { tabTitle } from "./tab-title";
import type { ShellPanes } from "./types";
import {
  arrangement,
  atHome,
  focusedSide,
  focusedTabId,
  type NarrowPane,
  narrowPane,
  openPanels,
  panelSides,
  peek,
  setFocusedSide,
  setNarrowPane,
  setPanelOpen,
  setPeek,
  setSplitSeen,
  showNotebook,
  studying,
  uncoverPage,
} from "./view";
import { pageFullscreen } from "./window-frame";
import { isBrowsing } from "./workspaces";

const DEFAULTS = defaultSession().panels;
const PANELS: PanelName[] = ["agent", "notebook"];
const PANEL_NAMES = { notebook: "Notebook", agent: "Ask Nagi" } as const;

/** Browse and Research: the toolbar, tabs, the page and whatever sits beside it. */
export function BrowseShell(props: { shell: ShellController; panes: ShellPanes; shown: boolean }) {
  let body!: HTMLDivElement;
  const size = useSize(() => body);
  const panels = () => props.shell.panels();
  /** Tabs in a window of their own need no more room than the page. */
  const narrow = () => size().width < NARROW && !tabsOnly();
  const layout = () => session.layout;
  const side = () => sidebarSide(arrangement());
  /** A compact sidebar takes no room: it comes out over the page when asked. */
  const compact = () => arrangement().compact && !narrow();
  const tabsAbove = () => arrangement().tabs === "top" && !narrow();
  /** Halves of a split one above the other, not side by side. */
  const rows = () => arrangement().split === "rows" && !narrow();

  /** The panels asked for, the one opened last first. A narrow window shows one pane. */
  const wanted = createMemo<PanelName[]>(() => {
    if (!props.shown) return [];
    if (!narrow()) return openPanels();
    const open = narrowPane();
    return open === "notebook" || open === "agent" ? [open] : [];
  });
  /** The notebook covers the page, which stays exactly as it was underneath. */
  const covered = () => !narrow() && wanted().includes("notebook") && session.notebookFull;
  const reading = () => studying() && session.research.id !== null;
  const sideOf = (name: PanelName) => panelSides()[name];
  /** A panel keeps the width of the side it is on. */
  const savedWidth = (on: Side) => (on === "left" ? panels().left : panels().right);
  /** What the sidebar keeps from a bare application rail on its own side. */
  const gap = () =>
    railGap(apps().shown && !apps().autoHide && !panel() ? arrangement().apps : null, side());
  const [railAnyway, setRailAnyway] = createSignal(false);
  const plan = createMemo(() =>
    planColumns({
      width: size().width,
      sidebar: compact() || !panels().railOpen ? null : { side: side(), width: panels().rail },
      panels: wanted()
        .filter((name) => !(name === "notebook" && covered()))
        .map((name) => ({ name, side: sideOf(name), width: savedWidth(sideOf(name)) })),
      gap: gap(),
      reading: reading(),
      insist: railAnyway(),
    }),
  );
  /**
   * A small window has room for the page and one side. The tabs step aside while
   * a panel is open, and come back with it closed or when asked for.
   */
  const tight = () => !narrow() && plan().crowded;
  createEffect(() => {
    if (!tight()) setRailAnyway(false);
  });
  const railOpen = () => panels().railOpen && (!tight() || railAnyway());
  const showRail = () =>
    props.shown && !tabsOnly() && (narrow() ? narrowPane() === "tabs" : !compact() && railOpen());
  /** Whether a panel is on screen. One opened before the other may have no room. */
  const visible = (name: PanelName) => {
    if (narrow()) return wanted().includes(name);
    return (name === "notebook" && covered()) || plan().panels.some((p) => p.name === name);
  };
  const widthOf = (name: PanelName) =>
    plan().panels.find((p) => p.name === name)?.width ?? savedWidth(sideOf(name));
  props.shell.rail.isOpen = railOpen;
  props.shell.side.shown = visible;
  props.shell.rail.toggle = () => {
    if (tight() && panels().railOpen) setRailAnyway((v) => !v);
    else {
      patchPanels({ railOpen: !panels().railOpen });
      setRailAnyway(true);
    }
  };
  const showDocument = () =>
    props.shown &&
    !covered() &&
    (!narrow() || narrowPane() === "document" || narrowPane() === "tool");

  const documentWidth = () => (narrow() ? size().width : plan().page);
  /** The length a split divides. */
  const documentLength = () => (rows() ? size().height : documentWidth());
  const asides: Partial<Record<PanelName, HTMLElement>> = {};
  const slides = () => props.shown && !narrow();
  /** A notebook that covers the home of Research grows out of its picture there instead. */
  const grows = () => atHome() && session.notebookFull;
  panelMotion({
    open: () => !!showRail(),
    active: slides,
    el: () => body?.querySelector<HTMLElement>(":scope > .sb"),
    get edge() {
      return side();
    },
  });

  useAppear(() => asides.agent?.querySelectorAll(".cv-scroll") ?? [], threadId);
  // The notebook grows over the page from where it lies beside it.
  createEffect(
    on(
      covered,
      (full, before) => {
        const aside = asides.notebook;
        if (!full || before !== false || !aside || reducedMotion()) return;
        const from = Math.max(0, aside.clientWidth - savedWidth(sideOf("notebook")));
        const cut = sideOf("notebook") === "left" ? `0 ${from}px 0 0` : `0 0 0 ${from}px`;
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
  createComputed(() => {
    setSplitSeen(showSplit());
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

  const togglePanel = (next: PanelName) => {
    if (next === "notebook" && isAway("research")) return showNotebook();
    if (narrow()) setNarrowPane(narrowPane() === next ? "document" : next);
    else setPanelOpen(next, !visible(next));
  };
  const closePanel = (name: PanelName) => {
    setNarrowPane("document");
    setPanelOpen(name, false);
  };
  const toggleAsk = () => {
    if (visible("agent")) closePanel("agent");
    else props.shell.askNagi();
  };

  /** Puts the reader back where they were: in the page, or where the page would be. */
  const focusPage = () => {
    const id = pageId();
    const region = () => body.querySelector<HTMLElement>('[data-region="document"]');
    if (id && isUp(id)) void call("browser_focus", { id }).catch(() => region()?.focus());
    else if (id) {
      // The palette or a menu has only just gone, and the page is not back yet.
      region()?.focus();
      void giveBack(id);
    } else requestAnimationFrame(() => region()?.focus());
  };
  const onPanelKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || modalOpen()) return;
    if ((e.target as Element).closest("dialog, .ui-menu")) return;
    e.preventDefault();
    closePanel("agent");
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
      ...paperItems(id),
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

  /** Browse, Research and Build, and what the one on screen can do about its window. */
  const layoutItems = (): MenuItem[] =>
    tabsOnly()
      ? []
      : [
          { heading: "Spaces" },
          ...LAYOUTS.map((l) => ({
            label: l.label,
            icon: l.icon,
            checked: l.value === layout(),
            hint: isAway(l.value) && isMain() ? "In its own window" : undefined,
            onSelect: () => void goToLayout(l.value),
          })),
          ...modeItems(layout()),
        ];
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
      noteItem(),
      incognitoItem(),
      { label: "Reopen closed tab", hint: keysOf("reopenTab"), onSelect: props.shell.reopenTab },
      ...pageTools(),
      "separator",
      {
        label: "Bookmarks",
        icon: "star",
        hint: keysOf("bookmarks"),
        onSelect: () => openSettings("general", "bookmarks"),
      },
      ...(managerName()
        ? [{ label: `Open ${managerName()}`, icon: "lock" as const, onSelect: openManager }]
        : []),
      "separator",
      ...layoutItems(),
      ...(isMain()
        ? [
            {
              label: isBrowsing(props.shell.project()) ? "Go to the start screen" : "Close project",
              icon: "home" as const,
              onSelect: props.shell.closeProject,
            },
            {
              label: apps().shown ? "Hide app rail" : "Show app rail",
              icon: "rail" as const,
              hint: keysOf("appRail"),
              onSelect: () => setShown(!apps().shown),
            },
            ...userMenu(),
          ]
        : ["separator" as const]),
      { label: "Settings", icon: "settings", onSelect: props.shell.openSettings },
    ];
    openMenu(e.currentTarget, "More", items, "end");
  };

  const BrowserView = (p: { id: string | null }) => {
    const web = () => {
      const url = p.id && (runtime[p.id]?.url ?? tabs.find((t) => t.id === p.id)?.url);
      return !!url && url !== NEW_TAB;
    };
    /** A new tab page stays until the page that was opened from it can be seen. */
    const view = createMemo<{ id: string | null; web: boolean; stays: boolean }>((was) => {
      const [id, on] = [p.id, web()];
      const from = was?.id === id && (!was.web || was.stays);
      return { id, web: on, stays: on && !!id && from && !isUp(id) && !runtime[id]?.error };
    });
    return (
      <>
        <Show when={!view().web || view().stays}>
          <NewTab shell={props.shell} tabId={p.id} />
        </Show>
        <Show when={view().web}>
          <props.panes.browser tabId={p.id as string} />
        </Show>
      </>
    );
  };

  const Half = (p: { side: "main" | "side" }) => {
    const id = () => (p.side === "main" ? session.activeTabId : session.splitTabId);
    const shownTab = () => tabs.find((t) => t.id === id());
    const page = () => {
      const t = shownTab();
      return t && (runtime[t.id]?.url ?? t.url) !== NEW_TAB ? t.id : undefined;
    };
    const showAskHint = () => {
      if (p.side !== "main" || tabsOnly() || !showDocument() || studying() || visible("agent")) {
        return false;
      }
      if (!settings() || settings()?.general.askHintSeen) return false;
      const t = shownTab();
      if (!t) return false;
      const live = runtime[t.id];
      const url = live?.url ?? t.url;
      return /^https?:\/\//i.test(url) && !live?.loading && !live?.error && !live?.warning;
    };
    const dismissAskHint = () => void saveSection("general", { askHintSeen: true });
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
              <Show when={shownTab()}>{(t) => <>{tabTitle(t())}</>}</Show>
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
        <Show when={showAskHint()}>
          <div class="sh-ask-hint" role="note" aria-label="Ask Nagi tip">
            <span>
              Ask about this page anytime with <strong>Ask</strong> <kbd>{keysOf("ask")}</kbd>
            </span>
            <div class="sh-ask-hint-actions">
              <Button kind="quiet" onClick={() => props.shell.askNagi()}>
                Try Ask
              </Button>
              <IconButton icon="close" size={14} label="Dismiss hint" onClick={dismissAskHint} />
            </div>
          </div>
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

  /**
   * A panel and the bar that sizes it. They stay where they are written and CSS places them by
   * their side, so moving one leaves its scroll and the keyboard alone.
   */
  const Beside = (p: { name: PanelName; children: JSX.Element }) => {
    let aside!: HTMLElement;
    const at = () => sideOf(p.name);
    const full = () => p.name === "notebook" && covered();
    const resize = (v: number, save: boolean) =>
      patchPanels(at() === "left" ? { left: v } : { right: v }, save);
    panelMotion({
      open: () => visible(p.name),
      active: () => slides() && !(p.name === "notebook" && grows()),
      el: () => aside,
      get edge() {
        return at();
      },
    });
    return (
      <>
        <Show when={visible(p.name) && !narrow() && !full()}>
          <Splitter
            label={`${PANEL_NAMES[p.name]} width`}
            controls={`nagi-panel-${p.name}`}
            orientation="vertical"
            side={at()}
            invert={at() === "right"}
            value={widthOf(p.name)}
            min={LIMITS.right[0]}
            max={largestColumn("right", size().width - gap(), [
              plan().sidebar,
              ...plan()
                .panels.filter((other) => other.name !== p.name)
                .map((other) => other.width),
            ])}
            onInput={(v) => resize(clampSize("right", v), false)}
            onCommit={saveSession}
            onReset={() => resize(DEFAULTS[layout()].right, true)}
          />
        </Show>
        <aside
          ref={(el) => {
            aside = el;
            asides[p.name] = el;
          }}
          id={props.shown ? `nagi-panel-${p.name}` : undefined}
          class="sh-right sheet"
          hidden={!visible(p.name)}
          data-panel={p.name}
          data-side={full() ? undefined : at()}
          data-full={full() ? "" : undefined}
          aria-label={PANEL_NAMES[p.name]}
          data-region="panel"
          tabIndex={-1}
          style={narrow() || full() ? undefined : { width: `${widthOf(p.name)}px` }}
          onKeyDown={(e) => p.name === "agent" && onPanelKey(e)}
        >
          {p.children}
        </aside>
      </>
    );
  };

  const switcher = (): Segment<NarrowPane>[] => [
    { value: "tabs", label: "Tabs", icon: "rail" },
    { value: "document", label: "Page", icon: "browse" },
    ...(isAway("research")
      ? []
      : [{ value: "notebook" as const, label: "Notebook", icon: "notebook" as const }]),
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
          askOpen={visible("agent")}
          notebookOpen={visible("notebook")}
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
          onTrust={props.shell.askTrust}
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
              onTrust={props.shell.askTrust}
              research={layout() === "research" ? props.panes.researchList : undefined}
            />
          </EdgeRail>
        </Show>
        <Show when={showRail()}>
          <Sidebar
            width={narrow() ? null : plan().sidebar}
            tabsAbove={tabsAbove()}
            actions={props.shell.actions}
            onSelectTab={props.shell.selectTab}
            onNewTab={() => void props.shell.newTab()}
            onOpenSite={props.shell.openSite}
            onTrust={props.shell.askTrust}
            research={layout() === "research" ? props.panes.researchList : undefined}
          />
        </Show>
        <Show when={showRail() && !narrow()}>
          <Splitter
            label="Sidebar width"
            controls="nagi-rail"
            orientation="vertical"
            invert={side() === "right"}
            value={plan().sidebar}
            min={LIMITS.rail[0]}
            max={largestColumn(
              "rail",
              size().width - gap(),
              plan().panels.map((p) => p.width),
            )}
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
                  <props.panes.research />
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

        <For each={PANELS}>
          {(name) => (
            <Beside name={name}>
              <Show when={name === "agent" && visible("agent")}>
                <TalkHead
                  shell={props.shell}
                  narrow={narrow()}
                  onClose={narrow() ? undefined : () => closePanel("agent")}
                />
              </Show>
              <div class="sh-panel-body">
                <Show when={name === "notebook"}>
                  <Keep when={visible("notebook")}>
                    <props.panes.notebook
                      full={covered()}
                      onFull={(full) => {
                        setSession("notebookFull", full);
                        saveSession();
                      }}
                      onClose={
                        narrow() || (covered() && !atHome())
                          ? undefined
                          : () => closePanel("notebook")
                      }
                      onOpenUrl={openUrl}
                    />
                  </Keep>
                </Show>
                {/* One conversation is on screen at a time: Build has its own. */}
                <Show when={name === "agent" && props.shown}>
                  <Keep when={visible("agent")}>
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
            </Beside>
          )}
        </For>
      </div>

      {/* A compact sidebar brings them along when it comes out, and leaves the page all the room. */}
      <Show when={props.shown && !narrow() && !tabsOnly() && !compact() && !showRail()}>
        <div class="sh-foot" data-region="switcher">
          <ModeSwitch />
          <Player actions={props.shell.actions} onSelectTab={props.shell.selectTab} />
        </div>
      </Show>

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
