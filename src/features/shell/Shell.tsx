import { createEffect, createMemo, on, onCleanup, onMount, Show } from "solid-js";
import { session, workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { type Command, CommandPalette, modalOpen, play } from "../../ui";
import { AppDock, apps, dockWidth } from "../apps";
import { findStep, openFind } from "../browser/find";
import { zoomPage } from "../browser/zoom";
import { leaveProposal, previewRun } from "../build";
import { runById } from "../conversation";
import { BrowseShell } from "./BrowseShell";
import { BuildShell } from "./BuildShell";
import { FullscreenNotice } from "./CaptionButtons";
import { CompareTabs } from "./CompareTabs";
import { shellCommands } from "./commands";
import { createShell } from "./controller";
import { attempt, refreshBookmarks } from "./data";
import { MoveConversation } from "./MoveConversation";
import { NARROW } from "./panels";
import { Keep, useSize } from "./parts";
import { bindShortcuts } from "./shortcuts";
import { TrustPrompt } from "./TrustPrompt";
import type { ShellActions, ShellPanes } from "./types";
import { arrangement, focusedTabId, resetView } from "./view";
import { pageFullscreen } from "./window-frame";

/** The window with a project open: Browse and Research, or Build. */
export function Shell(props: { panes: ShellPanes; actions: ShellActions; onSettings: () => void }) {
  let root!: HTMLDivElement;
  const size = useSize(() => root);
  /** Small is what is left beside the application rail, which is all the layout has. */
  const narrow = () => size().width - dockWidth(size().width) < NARROW;
  const shell = createShell({
    get actions() {
      return props.actions;
    },
    onSettings: () => props.onSettings(),
  });

  /** Browse and Research share a frame. Build has its own, which settles into place. */
  const arrive = () => {
    const layout = root.querySelector(".sh-layout:not([hidden])");
    if (!layout) return;
    play(layout, [{ opacity: 0.3 }, { opacity: 1 }], "--t-space");
    const rail = layout.querySelector(".sb");
    if (rail) play(rail, [{ translate: "-12px 0" }, { translate: "0 0" }], "--t-space");
    // A part holding a native page only fades: moving it would move the page.
    for (const part of layout.querySelectorAll(".sh-center, .bw-surfaces")) {
      if (part.querySelector(".browser-pane")) continue;
      play(part, [{ translate: "0 8px" }, { translate: "0 0" }], "--t-space");
    }
  };
  const building = createMemo(() => shell.building());
  createEffect(on(building, arrive, { defer: true }));
  onMount(() => {
    // Opening a project eases in. The first screen of a launch is just there.
    if (performance.now() > 3000) arrive();
  });

  // Trusting a project replaces its record, so watch which project it is.
  const projectId = createMemo(() => workspace()?.id);
  createEffect(
    on(projectId, () => {
      resetView();
      void attempt("Couldn't load bookmarks", refreshBookmarks);
    }),
  );

  // Decided changes lose their copy, so the preview goes back to the project. A run
  // of another conversation is not loaded here, which says nothing about it.
  createEffect(() => {
    const id = previewRun();
    const run = id ? runById(id) : undefined;
    if (run && run.review !== "open") leaveProposal();
  });

  /**
   * Gives a page the keyboard after the palette covered it. The page comes back
   * a moment later and can't take the keyboard before that, so this asks again
   * until it has, or until the person has gone somewhere else.
   */
  const giveBack = async (id: string) => {
    const at = document.activeElement;
    for (const wait of [60, 120, 240, 480]) {
      await new Promise((done) => setTimeout(done, wait));
      if (modalOpen() || document.activeElement !== at || !document.hasFocus()) return;
      await call("browser_focus", { id }).catch(() => {});
    }
  };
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
  const cycleRegion = (by: 1 | -1, fromPage: boolean) => {
    const all = [...document.querySelectorAll<HTMLElement>("[data-region]")].filter(
      // The window's own buttons are fixed, which leaves them without an offset parent.
      (r) => r.offsetParent !== null || r.getClientRects().length > 0,
    );
    const at = fromPage
      ? all.findIndex((r) => r.dataset.page)
      : all.findIndex((r) => r.contains(document.activeElement));
    const next = all[(at + by + all.length) % all.length];
    const page = next?.dataset.page;
    const app = next?.dataset.app;
    if (page) void call("browser_focus", { id: page }).catch(() => next.focus());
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
    (page || app ? next : (target ?? next))?.focus();
  };

  onMount(() => {
    onCleanup(
      bindShortcuts({
        tabNumber: shell.nthTab,
        address: () => {
          if (shell.building()) shell.revealBrowser();
          shell.focusAddress();
        },
        newTab: () => void shell.newTab(),
        closeTab: () => shell.closeTab(),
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
        reload: () => shell.onTab("reload"),
        back: () => shell.onTab("back"),
        forward: () => shell.onTab("forward"),
        nextRegion: ({ fromPage }) => cycleRegion(1, fromPage),
        previousRegion: ({ fromPage }) => cycleRegion(-1, fromPage),
        ask: () => shell.askNagi(),
        // Declined, the key is left for whatever has the keyboard.
        split: () => (shell.building() ? false : shell.split.toggle()),
        rail: () => (shell.building() || arrangement().compact ? shell.toggleRail() : false),
      }),
    );
  });

  /** The application rail and its panel, on whichever side the person keeps them. */
  const dock = (side: "left" | "right") => (
    <Show when={apps().side === side}>
      <AppDock side={side} width={size().width} filling={pageFullscreen()} />
    </Show>
  );

  return (
    <div
      ref={root}
      class="sh"
      data-layout={session.layout}
      data-narrow={narrow() ? "" : undefined}
      data-sidebar={arrangement().sidebar}
      data-page-fullscreen={pageFullscreen() ? "" : undefined}
    >
      <FullscreenNotice />
      <div class="sh-frame">
        {dock("left")}
        <Keep when={!shell.building()} class="sh-layout">
          <BrowseShell shell={shell} panes={props.panes} shown={!shell.building()} />
        </Keep>
        <Keep when={shell.building()} class="sh-layout">
          <BuildShell shell={shell} panes={props.panes} shown={shell.building()} />
        </Keep>
        {dock("right")}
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
      <CompareTabs page={shell.page} />
      <MoveConversation actions={props.actions} />
      <TrustPrompt open={shell.trusting()} workspace={workspace()} onClose={shell.closeTrust} />
    </div>
  );
}
