import { createEffect, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { saveSession, session, workspace } from "../../lib/app-state";
import type { BuildTool } from "../../lib/contracts";
import { call, on as listen } from "../../lib/ipc";
import { sidebarSide } from "../../lib/prefs/frame";
import { defaultSession } from "../../lib/session";
import {
  modalOpen,
  panelMotion,
  type Segment,
  Segmented,
  Splitter,
  showToast,
  useAppear,
} from "../../ui";
import { panel as appPanel, apps, dockWidth } from "../apps";
import { RAIL } from "../apps/model";
import { createGitSummary } from "../build";
import { DetailsCard } from "../build/DetailsCard";
import { GoToFile } from "../build/GoToFile";
import { ScriptsDialog } from "../build/Scripts";
import { SearchFiles } from "../build/SearchFiles";
import { EmptySurfacePicker, ToolTabs } from "../build/ToolTabs";
import {
  composerKey,
  conversation,
  focusComposer,
  newThread,
  openThread,
  startTask,
  threadId,
} from "../conversation";
import { BrowserTool, shownPage } from "./BrowserTool";
import { BuildHead } from "./BuildHead";
import { BuildRail } from "./BuildRail";
import { CodeTool } from "./CodeTool";
import type { ShellController } from "./controller";
import { attempt, patchPanels } from "./data";
import { EdgeRail } from "./EdgeRail";
import { previewProposal, showPage } from "./navigate";
import { clampSize, fitColumns, GUTTER, LIMITS, largestColumn, NARROW, railGap } from "./panels";
import { Guarded, Keep, useSize } from "./parts";
import { openSummary, rail } from "./rail";
import { bindShortcuts } from "./shortcuts";
import { markThread } from "./thread-actions";
import { waitingCount } from "./threads";
import {
  activeToolTab,
  addDevServer,
  closeRightPanel,
  frameOf,
  openToolTab,
  removeDevServersFor,
  reopenToolTab,
  selectFrameForThread,
  setBranchTick,
  setDetailsCardOpen,
  setGoToFileOpen,
  setSearchFilesOpen,
  splitToolTab,
  toggleDetailsCard,
  toggleMaximizePanel,
  toggleRightPanel,
  toggleTerminalDrawer,
  toolLabel,
} from "./tools";
import type { ShellPanes } from "./types";
import {
  arrangement,
  closeTool,
  type NarrowPane,
  narrowPane,
  setNarrowPane,
  setTalkWanted,
  showTalk,
  talkWanted,
} from "./view";
import "../build/frame-build.css";

/** Below this width beside the rail, an open right panel overlays the chat (like T3 at 900px). */
export const SINGLE_SURFACE = 884;
const MIN_TALK = 360;
const MIN_PANEL = 320;
const MIN_DRAWER = 180;
const DEFAULT_DRAWER = 280;
const DEFAULT_PANEL = 540;
/** Files fit beside the editor from this width of tool. */
const FILES_BESIDE = 720;
const DEFAULTS = defaultSession().panels.build;

/** Build: flat T3-style frame with thread list, conversation + bottom terminal drawer, and tabbed right panel. */
export function BuildShell(props: { shell: ShellController; panes: ShellPanes; shown: boolean }) {
  let root!: HTMLDivElement;
  let toolPane!: HTMLElement;
  let drawerPane!: HTMLElement;
  const size = useSize(() => root);
  const frame = useSize(() => root.closest<HTMLElement>(".sh-frame") ?? root);
  const panels = () => session.panels.build;
  const buildFrame = () => frameOf();
  const activeTab = () => activeToolTab();
  const splitTab = () => splitToolTab();
  const panelOpen = () => buildFrame().panelOpen;
  const terminalOpen = () => buildFrame().terminalOpen;
  const maximized = () => panelOpen() && buildFrame().maximized;

  const narrow = () => size().width < NARROW;
  const side = () => sidebarSide(arrangement());
  const mirrored = () => side() === "right";
  const gap = () =>
    railGap(apps().shown && !apps().autoHide && !appPanel() ? arrangement().apps : null, side());
  const compact = () => arrangement().compact && !narrow();
  const railW = () =>
    narrow() || compact() || !panels().railOpen
      ? 0
      : fitColumns(size().width, panels().rail, [], gap()).rail;
  const area = () => size().width - (railW() ? railW() + gap() : 0);

  /** Where the conversation column begins, for the breadcrumb in the top bar. */
  const sheetAt = () => {
    const start = arrangement().apps === "left" ? dockWidth(frame().width) - GUTTER : 0;
    if (mirrored() || !railW()) return start;
    return start + (start === RAIL ? GUTTER : 0) + railW();
  };

  /** Below SINGLE_SURFACE (e.g. 900px or mobile), the right panel overlays the chat. */
  const overlayPanel = () => narrow() || area() < SINGLE_SURFACE;
  const covered = () => panelOpen() && overlayPanel() && (!narrow() || narrowPane() === "tool");
  const panelShown = () => props.shown && panelOpen() && (!overlayPanel() || covered());
  const talkShown = () => {
    if (maximized() && !narrow()) return false;
    if (!narrow()) return true;
    return narrowPane() === "document" || (narrowPane() === "tool" && !panelOpen());
  };
  const railShown = () =>
    props.shown && (narrow() ? narrowPane() === "tabs" : !compact() && panels().railOpen);
  const sideBySide = () => panelShown() && !overlayPanel() && !maximized();

  /** Floating Details card sits over the empty top-right margin of the chat when open. */
  const detailsShown = () =>
    props.shown &&
    buildFrame().detailsOpen &&
    talkShown() &&
    !narrow() &&
    !covered() &&
    (!sideBySide() || area() - panelWidth() >= 680);

  const [panelSplit, setPanelSplit] = createSignal(0.5);

  const panelWidth = () => {
    if (maximized() || narrow()) return area();
    if (overlayPanel()) return Math.min(540, Math.max(320, Math.round(area() * 0.72)));
    const wanted = panels().right || DEFAULT_PANEL;
    const maxW = Math.max(MIN_PANEL, area() - MIN_TALK);
    return Math.round(Math.min(maxW, Math.max(MIN_PANEL, wanted)));
  };

  const drawerHeight = () => {
    const raw = panels().bottom || DEFAULT_DRAWER;
    const maxH = Math.max(MIN_DRAWER, Math.round(size().height * 0.65));
    return Math.round(Math.min(maxH, Math.max(MIN_DRAWER, raw)));
  };

  const slides = () => props.shown && !narrow();
  panelMotion({
    open: () => !!railShown(),
    active: slides,
    el: () => root?.querySelector<HTMLElement>(".bw-row > .sb"),
    get edge() {
      return side();
    },
  });
  panelMotion({ open: () => panelShown(), active: slides, el: () => toolPane, edge: "right" });
  useAppear(() => root.querySelectorAll(".bw-talk .cv-scroll"), threadId);

  // Remember right panel, tabs, drawer and details per conversation.
  createEffect(
    on(threadId, (id) => {
      selectFrameForThread(id, !conversation.open?.runs.length);
    }),
  );

  // Notice dev servers printed by terminals or scripts, and clear when a terminal exits.
  onMount(() => {
    const onOpenLink = (e: Event) => {
      const url = (e as CustomEvent<{ url?: string }>).detail?.url;
      if (url && /^https?:\/\//i.test(url)) {
        openToolTab("browser");
        openUrl(url);
      }
    };
    window.addEventListener("nagi:build-open-url", onOpenLink);
    const stops = [
      listen("terminal:server", (e) => {
        if (e.workspaceId === workspace()?.id) addDevServer(e.id, e.url);
      }),
      listen("terminal:exit", (e) => {
        removeDevServersFor(e.id);
      }),
    ];
    onCleanup(() => {
      window.removeEventListener("nagi:build-open-url", onOpenLink);
      for (const s of stops) void s.then((off) => off());
    });
  });

  // Sync any servers already running on open terminals for this project/thread.
  createEffect(() => {
    const wid = workspace()?.id;
    const tid = threadId();
    if (!props.shown || !wid || !workspace()?.trusted) return;
    void call("terminal_list", { workspaceId: wid, threadId: tid })
      .then((list) => {
        for (const t of list ?? []) {
          for (const url of t.servers ?? []) addDevServer(t.id, url);
        }
      })
      .catch(() => {});
  });

  const git = createGitSummary(() => props.shown);
  const waiting = () => waitingCount(conversation.open);
  const hasBrowser = () =>
    panelShown() && (activeTab()?.tool === "browser" || splitTab()?.tool === "browser");
  const pageId = () => (hasBrowser() ? shownPage() : null);

  const openUrl = (url: string) =>
    void attempt("Couldn't open that page", () => showPage(url, null, props.shell.actions));

  // Build-scoped keyboard shortcuts (only active while Build has focus and no web page does).
  onMount(() => {
    const visibleThreads = () => {
      const byId = new Map(rail.threads.map((t) => [t.id, t]));
      const rendered = [...document.querySelectorAll<HTMLElement>("#nagi-rail [data-thread]")]
        .map((el) => el.dataset.thread)
        .filter((id): id is string => Boolean(id))
        .map((id) => byId.get(id))
        .filter((t): t is NonNullable<typeof t> => Boolean(t && !t.settled && !t.archived));
      return rendered.length > 0 ? rendered : rail.threads.filter((t) => !t.settled && !t.archived);
    };

    onCleanup(
      bindShortcuts({
        buildTerminal: () => {
          toggleTerminalDrawer();
          return true;
        },
        buildPanel: () => {
          toggleRightPanel();
          return true;
        },
        buildMaximize: () => {
          toggleMaximizePanel();
          return true;
        },
        buildDetails: () => {
          toggleDetailsCard();
          return true;
        },
        buildDiff: () => {
          openToolTab("changes");
          return true;
        },
        buildReopenTab: () => reopenToolTab(),
        buildGoToFile: () => {
          if (!workspace()?.path) return false;
          setGoToFileOpen(true);
          return true;
        },
        buildSearchFiles: () => {
          if (!workspace()?.path) return false;
          setSearchFilesOpen(true);
          return true;
        },
        buildFindThread: () => {
          // Let Conversation's own FindInThread handler take Ctrl+F.
          return false;
        },
        buildNewThread: () => {
          void props.shell.newTalk();
          return true;
        },
        buildNewThreadProject: () => {
          void props.shell.askAfter(() => attempt("Couldn't start a conversation", newThread));
          return true;
        },
        buildOpenIn: () => {
          const w = workspace();
          if (!w?.path) return false;
          if (!w.trusted) {
            props.shell.askTrust();
            return true;
          }
          void call("work_apps")
            .then((apps) => {
              const target = apps.find((a) => a.id === "vscode") ?? apps[0];
              if (!target) return;
              return call("work_open_in", {
                threadId: threadId() ?? "",
                workspaceId: w.id,
                app: target.id,
                path: null,
              });
            })
            .catch((e) =>
              showToast(e instanceof Error ? e.message : "Could not open folder.", { error: true }),
            );
          return true;
        },
        buildSettle: () => {
          const summary = openSummary();
          if (!summary) return false;
          void markThread(summary, summary.settled ? "restore" : "settle");
          return true;
        },
        buildPin: () => {
          const summary = openSummary();
          if (!summary) return false;
          void markThread(summary, summary.pinned ? "unpin" : "pin");
          return true;
        },
        buildBranch: () => {
          setDetailsCardOpen(true);
          queueMicrotask(() => setBranchTick((n) => n + 1));
          return true;
        },
        buildModel: () => composerKey("model"),
        buildEffort: () => composerKey("effort"),
        buildEffortLess: () => composerKey("effort-less"),
        buildEffortMore: () => composerKey("effort-more"),
        buildPermissions: () => composerKey("permissions"),
        buildWorkspace: () => composerKey("workspace"),
        buildNextThread: () => {
          const list = visibleThreads();
          if (list.length < 2) return false;
          const idx = list.findIndex((t) => t.id === threadId());
          const next = list[(idx + 1) % list.length];
          if (next) void openThread(next.id);
          return true;
        },
        buildPrevThread: () => {
          const list = visibleThreads();
          if (list.length < 2) return false;
          const idx = list.findIndex((t) => t.id === threadId());
          const prev = list[(idx - 1 + list.length) % list.length];
          if (prev) void openThread(prev.id);
          return true;
        },
        buildThreadNumber: (n) => {
          const list = visibleThreads();
          const target = list[n - 1];
          if (!target) return false;
          void openThread(target.id);
          return true;
        },
      }),
    );
  });

  createEffect(() => {
    if (!props.shown || !talkWanted()) return;
    if (!narrow() && overlayPanel() && panelOpen()) closeRightPanel();
    setTalkWanted(false);
  });

  // On narrow screens, opening or closing the right panel moves directly to/from the tool pane.
  createEffect(
    on(
      panelOpen,
      (open) => {
        if (!props.shown || !narrow()) return;
        setNarrowPane(open ? "tool" : "document");
      },
      { defer: true },
    ),
  );

  const back = () => {
    closeTool();
    focusComposer();
  };

  /**
   * Escape leaves an open tool or details card for the message box.
   * A terminal needs Escape itself, and the conversation handles its own Escape.
   */
  const onToolKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || modalOpen()) return;
    if ((e.target as Element).closest(".xterm, dialog, .ui-menu, .bw-talk, .sb")) return;
    if (!panelOpen() && !buildFrame().detailsOpen) return;
    e.preventDefault();
    if (overlayPanel() && panelOpen()) closeRightPanel();
    focusComposer();
  };

  const renderSurface = (tool: BuildTool, width: number) => (
    <div class="bf-surface" data-tool={tool}>
      <Show when={tool === "browser"}>
        <BrowserTool shell={props.shell} panes={props.panes} />
      </Show>
      <Show when={tool === "preview"}>
        <Guarded
          what="the preview"
          pane={props.panes.preview}
          onTrust={props.shell.askTrust}
          onOpenFolder={() => void props.shell.openFolder()}
          onOpenSample={() => void props.shell.openSample()}
        />
      </Show>
      <Show when={tool === "files" || tool === "editor"}>
        <CodeTool
          panes={props.panes}
          shown={panelShown()}
          tool={tool as "files" | "editor"}
          beside={width >= FILES_BESIDE}
        />
      </Show>
      <Show when={tool === "changes"}>
        <Guarded
          what="Changes"
          pane={props.panes.changes}
          onTrust={props.shell.askTrust}
          onOpenFolder={() => void props.shell.openFolder()}
          onOpenSample={() => void props.shell.openSample()}
        />
      </Show>
      <Show when={tool === "terminal"}>
        <Guarded
          what="the terminal"
          pane={props.panes.terminal}
          onTrust={props.shell.askTrust}
          onOpenFolder={() => void props.shell.openFolder()}
          onOpenSample={() => void props.shell.openSample()}
        />
      </Show>
    </div>
  );

  const switcher = (): Segment<NarrowPane>[] => [
    { value: "tabs", label: "Conversations", icon: "rail" },
    { value: "document", label: "Conversation", icon: "agent" },
    ...(panelOpen()
      ? [
          {
            value: "tool" as const,
            label: activeTab() ? toolLabel(activeTab()?.tool ?? "browser") : "Tools",
            icon: "build" as const,
          },
        ]
      : []),
  ];
  const narrowValue = (): NarrowPane => {
    const now = narrowPane();
    if (now === "tabs") return "tabs";
    return now === "tool" && panelOpen() ? "tool" : "document";
  };

  const panelBodyWidth = () =>
    splitTab() ? Math.floor(panelWidth() * panelSplit()) : panelWidth();

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hears Escape from the controls inside
    <div class="bw bf" ref={root} data-narrow={narrow() ? "" : undefined} onKeyDown={onToolKey}>
      <Show when={props.shown}>
        <BuildHead
          shell={props.shell}
          narrow={narrow()}
          covered={covered()}
          sheet={sheetAt()}
          waiting={waiting()}
          git={git()}
          onBack={back}
        />
      </Show>
      <div class="bw-row bf-row">
        <Show when={props.shown && compact()}>
          <EdgeRail side={side()} width={clampSize("rail", panels().rail)}>
            <BuildRail shell={props.shell} width={null} />
          </EdgeRail>
        </Show>
        <Show when={railShown()}>
          <BuildRail shell={props.shell} width={narrow() ? null : railW()} />
        </Show>
        <Show when={railShown() && !narrow()}>
          <Splitter
            label="Sidebar width"
            controls="nagi-rail"
            orientation="vertical"
            invert={mirrored()}
            value={railW()}
            min={LIMITS.rail[0]}
            max={largestColumn("rail", size().width - gap(), [])}
            onInput={(v) => {
              if (v < LIMITS.rail[0] - 56) {
                patchPanels({ railOpen: false }, true);
                return;
              }
              patchPanels({ rail: clampSize("rail", v) }, false);
            }}
            onCommit={saveSession}
            onReset={() => patchPanels({ rail: DEFAULTS.rail })}
          />
        </Show>

        <div class="bw-main bf-main" hidden={narrow() && narrowPane() === "tabs"}>
          <div class="bw-surfaces bf-surfaces">
            {/* Middle column: conversation + bottom terminal drawer (right panel keeps full height). */}
            <div class="bf-center" hidden={!talkShown()}>
              <section
                class="bw-talk bf-talk sheet"
                data-region="document"
                data-beside={sideBySide() ? "" : undefined}
                aria-label="Conversation"
                tabIndex={-1}
              >
                <Show when={props.shown}>
                  <props.panes.conversation
                    compact={false}
                    pageId={pageId()}
                    onOpenUrl={openUrl}
                    onTrust={props.shell.askTrust}
                    onBuild={() => {
                      showTalk();
                      void startTask().then(focusComposer);
                    }}
                    onPreview={previewProposal}
                  />
                </Show>
                <Show when={detailsShown()}>
                  <DetailsCard onOpenUrl={openUrl} onTrust={props.shell.askTrust} />
                </Show>
              </section>

              <Show when={props.shown && terminalOpen()}>
                <Splitter
                  label="Terminal height"
                  orientation="horizontal"
                  invert
                  value={drawerHeight()}
                  min={MIN_DRAWER}
                  max={Math.max(MIN_DRAWER, Math.round(size().height * 0.65))}
                  onInput={(v) => patchPanels({ bottom: clampSize("bottom", v) }, false)}
                  onCommit={saveSession}
                  onReset={() => patchPanels({ bottom: DEFAULT_DRAWER })}
                />
              </Show>
              <Keep when={props.shown && terminalOpen()} class="bf-drawer-keep">
                <section
                  ref={drawerPane}
                  class="bf-drawer"
                  data-region="terminal"
                  aria-label="Terminal drawer"
                  style={{ height: `${drawerHeight()}px` }}
                >
                  <Guarded
                    what="the terminal"
                    pane={props.panes.terminal}
                    onTrust={props.shell.askTrust}
                    onOpenFolder={() => void props.shell.openFolder()}
                    onOpenSample={() => void props.shell.openSample()}
                  />
                </section>
              </Keep>
            </div>

            <Show when={sideBySide()}>
              <Splitter
                label="Right panel width"
                orientation="vertical"
                invert
                value={panelWidth()}
                min={MIN_PANEL}
                max={Math.max(MIN_PANEL, area() - MIN_TALK)}
                onInput={(v) => patchPanels({ right: clampSize("right", v) }, false)}
                onCommit={saveSession}
                onReset={() => patchPanels({ right: DEFAULT_PANEL })}
              />
            </Show>

            {/* Right panel: tabs, empty surface picker, or two tools side-by-side. */}
            <section
              ref={toolPane}
              class="bw-tool bf-panel sheet"
              data-region="tool"
              data-overlay={overlayPanel() && !narrow() ? "" : undefined}
              data-maximized={maximized() ? "" : undefined}
              data-page={hasBrowser() ? (shownPage() ?? undefined) : undefined}
              aria-label={activeTab() ? toolLabel(activeTab()?.tool ?? "browser") : "Right panel"}
              tabIndex={-1}
              hidden={!panelShown()}
              style={
                !maximized() && !narrow() && panelShown()
                  ? { flex: "none", width: `${panelWidth()}px` }
                  : undefined
              }
            >
              <Show when={panelShown()}>
                <ToolTabs changed={git()?.changed ?? 0} />
                <Show when={activeTab()} fallback={<EmptySurfacePicker />}>
                  {(primary) => (
                    <div class="bf-panel-body" data-split={splitTab() ? "" : undefined}>
                      <div
                        class="bf-panel-pane"
                        style={
                          splitTab()
                            ? { flex: "none", width: `${Math.round(panelSplit() * 100)}%` }
                            : undefined
                        }
                      >
                        {renderSurface(primary().tool, panelBodyWidth())}
                      </div>
                      <Show when={splitTab()}>
                        {(secondary) => (
                          <>
                            <Splitter
                              label="Split tools width"
                              orientation="vertical"
                              value={panelSplit()}
                              min={0.25}
                              max={0.75}
                              scale={panelWidth()}
                              onInput={(v) => setPanelSplit(Math.min(0.75, Math.max(0.25, v)))}
                              onCommit={() => {}}
                              onReset={() => setPanelSplit(0.5)}
                            />
                            <div class="bf-panel-pane">
                              {renderSurface(
                                secondary().tool,
                                Math.floor(panelWidth() * (1 - panelSplit())),
                              )}
                            </div>
                          </>
                        )}
                      </Show>
                    </div>
                  )}
                </Show>
              </Show>
            </section>
          </div>
        </div>
      </div>

      <Show when={props.shown}>
        <GoToFile />
        <SearchFiles />
        <ScriptsDialog />
      </Show>

      <Show when={props.shown && narrow()}>
        <nav class="sh-switcher" aria-label="Panes" data-region="switcher">
          <Segmented
            look="float"
            stacked
            label="Pane"
            value={narrowValue()}
            options={switcher()}
            onChange={setNarrowPane}
          />
        </nav>
      </Show>
    </div>
  );
}
