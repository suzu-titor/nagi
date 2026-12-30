import { createEffect, createMemo, lazy, on, onCleanup, onMount, Show, Suspense } from "solid-js";
import { session, tabs, workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { sidebarSide } from "../../lib/prefs/frame";
import { isAway, isMain, tabsOnly } from "../../lib/windows";
import { appear, type Command, CommandPalette, openMenu, slideIn } from "../../ui";
import { AppDock, closePanel, dockWidth, openId, reloadApp } from "../apps";
import { findStep, openFind } from "../browser/find";
import { covered } from "../browser/on-screen";
import { pageTool } from "../browser/trail";
import { zoomPage } from "../browser/zoom";
import { leaveProposal, previewRun } from "../build";
import { runById } from "../conversation";
import { newIncognito, onBookmarks } from "../incognito/open";
import { preparePages } from "../notebook";
import { settingsOpen } from "../settings/state";
import { StickyNote, toggleNote } from "../sticky";
import { newBuild } from "../t3";
import { T3Shell } from "../t3/T3Shell";
import { BrowseShell } from "./BrowseShell";
import { BuildShell } from "./BuildShell";
import { starting } from "./between";
import { FullscreenNotice } from "./CaptionButtons";
import { CompareTabs } from "./CompareTabs";
import { shellCommands } from "./commands";
import { createShell } from "./controller";
import { attempt, refreshBookmarks } from "./data";
import { giveBack } from "./give-back";
import { layoutMenu } from "./layout-menu";
import { MoveConversation } from "./MoveConversation";
import { showPage } from "./navigate";
import { NARROW } from "./panels";
import { Keep, useSize } from "./parts";
import { bindShortcuts } from "./shortcuts";
import { NEW_TAB } from "./sites";
import { TabStrip } from "./TabStrip";
import { type Bar, Toolbar } from "./Toolbar";
import { TrustPrompt } from "./TrustPrompt";
import type { ShellActions, ShellPanes } from "./types";
import { arrangement, barRoom, focusedTabId, pageBeside, resetView } from "./view";
import { cameFrom, goBack, nthMode } from "./way-back";
import { pageFullscreen } from "./window-frame";

/** Only for who asks for it, so the first screen does not wait for Research. */
const StartResearch = lazy(() => import("./StartResearch"));

/** The window with a project open: Browse and Research, or Build. */
export function Shell(props: { panes: ShellPanes; actions: ShellActions; onSettings: () => void }) {
  let root!: HTMLDivElement;
  const size = useSize(() => root);
  /** Small is what is left beside the application rail, which is all the layout has. */
  const narrow = () => size().width - dockWidth(size().width) < NARROW && !tabsOnly();
  /** The tabs of Browse are along the top in every mode, unless they are in another window. */
  const tabsAlong = () =>
    arrangement().tabs === "top" &&
    // A small Browse has them in a pane of their own. Build has them here or nowhere.
    (shell.building() ? barRoom() >= NARROW && newBuild() && !isAway("browse") : !narrow());
  const shell = createShell({
    get actions() {
      return props.actions;
    },
    onSettings: () => props.onSettings(),
  });

  /**
   * Another workspace: the desk, the bar, the sidebar and the sheets keep their places, and only
   * what is written on them is new. The switch between them glides by itself.
   */
  const SHEETS = ".sheet > *";
  const AROUND = ".sb > :not(.sb-foot), .bw-name, .bw-tools, .t3-wait";
  const arrive = (parts: string) => {
    // A workspace that was never open is made in this same turn, just after this.
    queueMicrotask(() => {
      const layout = root.querySelector(".sh-layout:not([hidden])");
      if (layout) appear(layout.querySelectorAll(parts));
    });
  };
  const place = createMemo(() => session.layout);
  createEffect(
    on(
      place,
      (now, before) => {
        // Browse and Research share all but the sheet.
        const apart = now === "build" || before === "build";
        arrive(apart ? `${SHEETS}, ${AROUND}` : SHEETS);
      },
      { defer: true },
    ),
  );
  const places = createMemo(() => {
    const { tabs, apps, ask, notebook } = arrangement();
    return { tabs, sidebar: sidebarSide(arrangement()), apps, ask, notebook };
  });
  /**
   * What is moved to another side comes in once from there. The page is already in its place:
   * nothing is made again, so its scroll and the keyboard stay where they were.
   */
  createEffect(
    on(places, (now, before) => {
      // A native page may have moved without changing size. It measures again when this does.
      document.documentElement.dataset.arrangement = Object.values(now).join(" ");
      // Settings lies over it all, and what is behind is simply in its place afterwards.
      if (!before || settingsOpen()) return;
      const come = (what: string, from: "left" | "right") => {
        for (const el of root.querySelectorAll<HTMLElement>(what)) {
          if (el.checkVisibility?.() !== false && !el.dataset.leaving) slideIn(el, from);
        }
      };
      const shown = ".sh-layout:not([hidden])";
      if (now.sidebar !== before.sidebar) come(`${shown} .sb`, now.sidebar);
      else if (now.tabs !== before.tabs)
        appear(root.querySelectorAll(`${shown} :is(.sb-section, .sb-places)`));
      if (now.tabs === "top" && before.tabs !== "top") appear(root.querySelectorAll(".sh-strip"));
      if (now.apps !== before.apps) come(":scope .sh-frame > [data-side]", now.apps);
      if (now.ask !== before.ask) come(`${shown} [data-panel="agent"]`, now.ask);
      if (now.notebook !== before.notebook) come(`${shown} [data-panel="notebook"]`, now.notebook);
    }),
  );
  /** A right click or Shift+F10 where the tabs are, on nothing that has a menu of its own. */
  const arrangeAt = (e: MouseEvent) => {
    const at = e.target as Element;
    if (
      e.defaultPrevented ||
      !at.closest(".sb, .sh-strip, [data-rail-toggle], [aria-controls='nagi-rail']")
    )
      return;
    if (at.closest(".sb-row, input, textarea, [contenteditable='true']")) return;
    openMenu(e, "Layout", layoutMenu(shell));
  };
  onMount(() => {
    // Opening a project eases in. The first screen of a launch is just there.
    if (performance.now() > 3000) arrive(`${SHEETS}, ${AROUND}`);
  });

  // Trusting a project replaces its record, so watch which project it is.
  const projectId = createMemo(() => workspace()?.id);
  createEffect(
    on(projectId, () => {
      resetView();
      void attempt("Couldn't load bookmarks", refreshBookmarks);
    }),
  );

  // An incognito window has no project, so it only says that they changed.
  onCleanup(onBookmarks(() => void refreshBookmarks().catch(() => {})));

  // Pages of the notebook can be found from here, also when it was never open.
  createEffect(() => {
    const id = projectId();
    if (id && shell.palette()) void preparePages(id);
  });

  // Decided changes lose their copy, so the preview goes back to the project. A run
  // of another conversation is not loaded here, which says nothing about it.
  createEffect(() => {
    const id = previewRun();
    const run = id ? runById(id) : undefined;
    if (run && run.review !== "open") leaveProposal();
  });

  /** The page that had the keyboard when the palette opened. Closing it unused gives it back. */
  let openedFrom: string | null = null;
  const closePalette = () => {
    shell.setPalette(false);
    const id = openedFrom;
    openedFrom = null;
    // A chosen command runs right after this, and decides about the keyboard itself.
    let chosen = false;
    onChosen = () => {
      chosen = true;
    };
    queueMicrotask(() => {
      if (id && !chosen) void giveBack(id);
    });
  };
  let onChosen = () => {};
  const noting = (command: Command): Command => ({
    ...command,
    run: () => {
      onChosen();
      command.run();
    },
  });

  /** F6 moves between the main areas, including into a web page. */
  const cycleRegion = (by: 1 | -1, fromPage: boolean, tabId: string | null) => {
    // Build names no tab with its keys, and a page can stand next to it.
    const inBuild = !tabId && shell.building();
    const all = [...document.querySelectorAll<HTMLElement>("[data-region]")].filter(
      // The window's own buttons are fixed, which leaves them without an offset parent.
      (r) => r.offsetParent !== null || r.getClientRects().length > 0,
    );
    const at = fromPage
      ? all.findIndex((r) => (inBuild ? r.dataset.build !== undefined : r.dataset.page))
      : all.findIndex((r) => r.contains(document.activeElement));
    const next = all[(at + by + all.length) % all.length];
    const page = next?.dataset.page;
    const app = next?.dataset.app;
    const build = next?.dataset.build !== undefined;
    if (page) void call("browser_focus", { id: page }).catch(() => next.focus());
    else if (build) void call("t3_focus").catch(() => next.focus());
    else if (app) void call("apps_focus", { id: app }).catch(() => next.focus());
    // Panels keep hidden parts, which can't take the keyboard.
    const first = (what: string) =>
      [...(next?.querySelectorAll<HTMLElement>(what) ?? [])].find((el) => el.offsetParent !== null);
    // A conversation is entered at its message box, not at the first button in a reply.
    const target =
      first(".cv-composer textarea") ??
      first(
        'input, [contenteditable="true"], textarea, [aria-current="page"], button:not(:disabled)',
      );
    (page || app || build ? next : (target ?? next))?.focus();
  };

  /** In a split a key is about the page it was pressed in, whatever the toolbar shows. */
  const ownTab = (tabId: string | null | undefined) =>
    tabId && tabs.some((t) => t.id === tabId) ? tabId : undefined;
  const onPage = (what: "back" | "forward" | "reload", tabId: string | null | undefined) => {
    const app = covered() ? openId() : null;
    if (!app) return shell.onTab(what, ownTab(tabId));
    if (what === "reload") return reloadApp(app);
    void call(what === "back" ? "apps_back" : "apps_forward", { id: app }).catch(() => {});
  };

  onMount(() => {
    onCleanup(
      bindShortcuts({
        tabNumber: shell.nthTab,
        modeNumber: (n) => (tabsOnly() ? false : nthMode(n, props.actions)),
        modeBefore: () => (tabsOnly() || !cameFrom() ? false : goBack(props.actions)),
        address: () => {
          if (shell.building() && !newBuild()) shell.revealBrowser();
          shell.focusAddress(true);
        },
        newTab: () => void shell.newTab(),
        incognito: () => newIncognito(),
        closeTab: ({ tabId }) => {
          // What fills the window is what closes, not a tab behind it.
          if (covered()) closePanel();
          else shell.closeTab(ownTab(tabId));
        },
        reopenTab: shell.reopenTab,
        palette: ({ fromPage }) => {
          openedFrom = fromPage ? focusedTabId() : null;
          shell.setPalette((v) => !v);
        },
        find: ({ tabId }) => openFind(tabId ?? focusedTabId()),
        findNext: ({ tabId }) => findStep(tabId ?? focusedTabId(), false),
        findPrevious: ({ tabId }) => findStep(tabId ?? focusedTabId(), true),
        zoomIn: ({ tabId }) => zoomPage("in", tabId ?? focusedTabId()),
        zoomOut: ({ tabId }) => zoomPage("out", tabId ?? focusedTabId()),
        zoomReset: ({ tabId }) => zoomPage("reset", tabId ?? focusedTabId()),
        nextTab: () => shell.cycleTab(1),
        previousTab: () => shell.cycleTab(-1),
        reload: ({ tabId }) => onPage("reload", tabId),
        back: ({ tabId }) => onPage("back", tabId),
        forward: ({ tabId }) => onPage("forward", tabId),
        pageTool: (tool) => {
          const id = focusedTabId();
          if (!id || (shell.building() && !pageBeside()) || shell.url() === NEW_TAB) return false;
          pageTool(id, tool);
        },
        nextRegion: ({ fromPage, tabId }) => cycleRegion(1, fromPage, tabId),
        previousRegion: ({ fromPage, tabId }) => cycleRegion(-1, fromPage, tabId),
        // Declined, the key is left for whatever has the keyboard.
        ask: () => (tabsOnly() ? false : shell.askNagi()),
        note: ({ fromPage }) => toggleNote(fromPage),
        split: () => {
          if (!shell.building()) return shell.split.toggle();
          if (!newBuild()) return false;
          shell.toggleBeside();
        },
        rail: () => {
          if (tabsOnly()) return false;
          return shell.building() || arrangement().compact ? shell.toggleRail() : false;
        },
      }),
    );
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hears the menu key from what it holds
    <div
      ref={root}
      class="sh"
      data-layout={shell.building() && newBuild() ? "build-page" : session.layout}
      data-narrow={narrow() ? "" : undefined}
      data-sidebar={sidebarSide(arrangement())}
      data-compact-tabs={arrangement().compactTabs ? "" : undefined}
      onContextMenu={arrangeAt}
      data-tabs-only={tabsOnly() ? "" : undefined}
      data-page-fullscreen={pageFullscreen() ? "" : undefined}
    >
      <FullscreenNotice />
      {/* The bar and the tabs along the top stay while the modes change under them. */}
      <Show when={newBuild() || !shell.building()}>
        <Show when={shell.bar()}>
          <Toolbar shell={shell} {...(shell.bar() as Bar)} />
        </Show>
      </Show>
      <div class="sh-frame">
        <Show when={isMain()}>
          <AppDock side={arrangement().apps} width={size().width} filling={pageFullscreen()} />
        </Show>
        <Show when={tabsAlong()}>
          <TabStrip
            onSelect={shell.selectTab}
            onNewTab={() => void shell.newTab()}
            onTrust={shell.askTrust}
            actions={props.actions}
          />
        </Show>
        <Keep when={!shell.building()} class="sh-layout">
          <BrowseShell shell={shell} panes={props.panes} shown={!shell.building()} />
        </Keep>
        <Keep when={shell.building()} class="sh-layout">
          <Show
            when={newBuild()}
            fallback={<BuildShell shell={shell} panes={props.panes} shown={shell.building()} />}
          >
            <T3Shell shell={shell} pane={props.panes.browser} shown={shell.building()} />
          </Show>
        </Keep>
      </div>

      <CommandPalette
        open={shell.palette()}
        commands={shellCommands(shell).map(noting)}
        fallback={(query) =>
          noting({
            id: "search",
            group: "Web",
            label: `Search for “${query}”`,
            icon: "search",
            run: () => void shell.navigate(query),
          })
        }
        onClose={closePalette}
      />
      <StickyNote
        onOpenUrl={(url) =>
          void attempt("Couldn't open that page", () => showPage(url, null, props.actions))
        }
      />
      <CompareTabs page={shell.page} />
      <MoveConversation actions={props.actions} />
      <Show when={starting()} keyed>
        {(talk) => (
          <Suspense>
            <StartResearch talk={talk} />
          </Suspense>
        )}
      </Show>
      <TrustPrompt
        open={!!shell.trusting()}
        workspace={shell.trusting()}
        onClose={shell.closeTrust}
      />
    </div>
  );
}
