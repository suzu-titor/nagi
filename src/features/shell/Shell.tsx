import { createEffect, createMemo, on, onCleanup, onMount } from "solid-js";
import { session, workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { CommandPalette, play } from "../../ui";
import { previewFrom, previewRun } from "../build";
import { runById } from "../conversation";
import { BrowseShell } from "./BrowseShell";
import { BuildShell } from "./BuildShell";
import { shellCommands } from "./commands";
import { createShell } from "./controller";
import { attempt, refreshBookmarks } from "./data";
import { NARROW } from "./panels";
import { Keep, useSize } from "./parts";
import { bindShortcuts } from "./shortcuts";
import { TrustPrompt } from "./TrustPrompt";
import type { ShellActions, ShellPanes } from "./types";
import { resetView } from "./view";

/** The window with a project open: Browse and Research, or Build. */
export function Shell(props: { panes: ShellPanes; actions: ShellActions; onSettings: () => void }) {
  let root!: HTMLDivElement;
  const size = useSize(() => root);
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

  // Decided changes lose their copy, so the preview goes back to the project.
  createEffect(() => {
    const id = previewRun();
    if (id && runById(id)?.review !== "open") void previewFrom(null);
  });

  /** F6 moves between the main areas, including into a web page. */
  const cycleRegion = (by: 1 | -1, fromPage: boolean) => {
    const all = [...document.querySelectorAll<HTMLElement>("[data-region]")].filter(
      (r) => r.offsetParent !== null,
    );
    const at = fromPage
      ? all.findIndex((r) => r.dataset.page)
      : all.findIndex((r) => r.contains(document.activeElement));
    const next = all[(at + by + all.length) % all.length];
    const page = next?.dataset.page;
    if (page) void call("browser_focus", { id: page }).catch(() => next.focus());
    // A conversation is entered at its message box, not at the first button in a reply.
    const target =
      next?.querySelector<HTMLElement>(".cv-composer textarea") ??
      next?.querySelector<HTMLElement>(
        'input, [contenteditable="true"], textarea, [aria-current="page"], button:not(:disabled)',
      );
    (page ? next : (target ?? next))?.focus();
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
        palette: () => {
          shell.setPalette((v) => !v);
        },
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
        rail: () => (shell.building() ? shell.toggleRail() : false),
      }),
    );
  });

  return (
    <div
      ref={root}
      class="sh"
      data-layout={session.layout}
      data-narrow={size().width < NARROW ? "" : undefined}
    >
      <Keep when={!shell.building()} class="sh-layout">
        <BrowseShell shell={shell} panes={props.panes} shown={!shell.building()} />
      </Keep>
      <Keep when={shell.building()} class="sh-layout">
        <BuildShell shell={shell} panes={props.panes} shown={shell.building()} />
      </Keep>

      <CommandPalette
        open={shell.palette()}
        commands={shellCommands(shell)}
        fallback={(query) => ({
          id: "search",
          group: "Web",
          label: `Search for “${query}”`,
          icon: "search",
          run: () => shell.navigate(query),
        })}
        onClose={() => shell.setPalette(false)}
      />
      <TrustPrompt open={shell.trusting()} workspace={workspace()} onClose={shell.closeTrust} />
    </div>
  );
}
