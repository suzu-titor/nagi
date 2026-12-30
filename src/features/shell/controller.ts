import { createEffect, createMemo, createSignal, on } from "solid-js";
import {
  runtime,
  saveSession,
  session,
  setSession,
  settings,
  tabs,
  workspace,
} from "../../lib/app-state";
import type { Shortcut, Tab, Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { elsewhere, isAway } from "../../lib/windows";
import { modalOpen, movedOn } from "../../ui";
import { closePanel } from "../apps/state";
import { covered } from "../browser/on-screen";
import { focusComposer, newThread, takePrepared } from "../conversation";
import { newBuild, newThread as newInBuild, toggleBuildSidebar } from "../t3";
import {
  attempt,
  bookmarks,
  openSample as openSampleWorkspace,
  patchPanels,
  pickFolder,
  refreshBookmarks,
  saveSection,
} from "./data";
import { askProjectForBuild } from "./move";
import { goToBuild, goToLayout } from "./navigate";
import { createPageActions } from "./page-actions";
import type { PanelName } from "./panels";
import { neighbour, sortTabs } from "./reorder";
import { NEW_TAB, siteName, tileTabs } from "./sites";
import type { Bar } from "./Toolbar";
import { groupById, saveGroup, shownTabs } from "./tab-groups";
import { linkTile, tileOf } from "./tile-tabs";
import type { ShellActions } from "./types";
import {
  arrangement,
  closeBeside,
  focusedSide,
  focusedTabId,
  openTool,
  pageBeside,
  peek,
  setFocusedSide,
  setNarrowPane,
  setPeek,
  showBeside,
  showPanel,
  showTalk,
  splitSeen,
  studying,
  uncoverPage,
} from "./view";
import { frameState } from "./window-frame";
import { isBrowsing } from "./workspaces";

/** What both arrangements of the shell do with tabs, pages and projects. */
export function createShell(props: { actions: ShellActions; onSettings: () => void }) {
  const [palette, setPalette] = createSignal(false);
  const [trusting, setTrusting] = createSignal<Workspace | null>(null);

  const building = () => session.layout === "build";
  const panels = () => session.panels[session.layout];
  /** A folded group is stepped over. */
  const sorted = createMemo(shownTabs);
  const tab = createMemo(() => tabs.find((t) => t.id === focusedTabId()));
  // However a tab came to be the one in use, its group opens for it.
  createEffect(
    on(focusedTabId, () => {
      const group = groupById(tab()?.groupId);
      if (group?.collapsed) void saveGroup(group.id, { collapsed: false });
    }),
  );
  const live = () => {
    const id = tab()?.id;
    return id ? runtime[id] : undefined;
  };
  const url = () => live()?.url ?? tab()?.url ?? NEW_TAB;
  const bookmarked = () => bookmarks().some((b) => b.url === url());

  /** At once, so no key typed after the shortcut is lost, and again once it has drawn. */
  const focusAddress = (select = false) => {
    if (covered()) closePanel();
    const focus = () => document.getElementById("nagi-address")?.focus();
    focus();
    // It may have had the keyboard already, or have sent it to the field of a new tab page.
    const at = document.activeElement;
    if (select && at instanceof HTMLInputElement) at.select();
    requestAnimationFrame(focus);
  };

  /** What the mode on screen puts in the bar. */
  const [bar, setBar] = createSignal<Bar | null>(null);

  /** Puts a page on screen: next to Build, or in Browse when there is no room for both. */
  const revealBrowser = () => {
    // An app that fills the window gives way to the page that was asked for.
    if (covered()) closePanel();
    if (building() && newBuild()) {
      if (showBeside()) return;
      goToLayout("browse");
      setNarrowPane("document");
    } else if (building()) openTool("browser");
    else {
      uncoverPage();
      setNarrowPane("document");
    }
  };

  const toggleBeside = () => (pageBeside() ? closeBeside() : revealBrowser());

  const selectTab = (id: string) => {
    revealBrowser();
    if (id === session.activeTabId) setFocusedSide("main");
    else if (!building() && id === session.splitTabId && splitSeen()) setFocusedSide("side");
    else if (
      !building() &&
      session.splitTabId &&
      id !== session.splitTabId &&
      focusedSide() === "side"
    ) {
      setSession("splitTabId", id);
      saveSession();
    } else void attempt("Couldn't open that tab", () => props.actions.selectTab(id));
  };
  /** An empty tab that is on its way. What is typed until it is here is meant for it. */
  const [coming, setComing] = createSignal<Promise<true | undefined> | null>(null);
  let sent = false;
  const newTab = async (to?: string) => {
    // A window with only Build has no tabs of its own.
    if (building() && newBuild() && elsewhere("browse", { kind: "page", url: to ?? NEW_TAB }))
      return;
    revealBrowser();
    setFocusedSide("main");
    const opened = attempt("Couldn't open a new tab", async () => {
      await props.actions.newTab(to);
      return true as const;
    });
    if (to) return void (await opened);
    setComing(opened);
    sent = false;
    focusAddress();
    await opened;
    if (coming() !== opened) return;
    setComing(null);
    // Not after Enter, when the keyboard belongs to the page.
    if (!sent) focusAddress();
  };
  // A new tab page takes what is typed however it came on screen, unless the keyboard is in use.
  const blank = () => {
    if (studying() || (building() && !pageBeside())) return null;
    // With the last tab closed the page is there for none.
    if (!session.activeTabId && tabs.length === 0) return "none";
    return tab() && url() === NEW_TAB ? focusedTabId() : null;
  };
  createEffect(
    on(blank, (id) => {
      if (!id || coming()) return;
      requestAnimationFrame(() => {
        if (blank() !== id || coming() || covered() || modalOpen()) return;
        const at = document.activeElement;
        const pressed =
          at?.closest("[data-tab], .sh-toolbar button") && !at.matches(":focus-visible");
        if (at && at !== document.body && !pressed) return;
        if (!document.hasFocus() && frameState().focused && !building())
          void call("browser_focus_ui").catch(() => {});
        focusAddress();
      });
    }),
  );
  const openSite = (site: Shortcut) => {
    const all = sortTabs(tabs);
    const name = siteName(site.url);
    const tabUrl = (t: Tab) => runtime[t.id]?.url ?? t.url;
    const owned = tileTabs(all, settings()?.pinnedSites ?? [], tabUrl, tileOf).get(site.id);
    const pinned =
      (owned ? all.find((t) => t.id === owned) : undefined) ??
      all.find((t) => t.pinned && siteName(tabUrl(t)) === name);
    if (pinned) return selectTab(pinned.id);
    const open = all.find((t) => siteName(tabUrl(t)) === name);
    if (open) {
      selectTab(open.id);
      linkTile(open.id, site.id);
      void attempt("Couldn't change that tab", () => props.actions.setTabPinned(open.id, true));
      return;
    }
    revealBrowser();
    setFocusedSide("main");
    void attempt("Couldn't open a new tab", async () => {
      const before = new Set(tabs.map((t) => t.id));
      const made = (await props.actions.newTab(site.url)) as Tab | undefined;
      const id = made?.id ?? tabs.find((t) => !before.has(t.id))?.id;
      if (!id) return;
      linkTile(id, site.id);
      await props.actions.setTabPinned(id, true);
    });
  };
  const navigate = async (text: string, id?: string | null, aside = false) => {
    // With Browse in a window of its own the address goes there, and brings it forward.
    if (!building() || !isAway("browse")) revealBrowser();
    if (aside) {
      setFocusedSide("main");
      return void attempt("Couldn't open that address", () =>
        props.actions.navigateInput(text, null),
      );
    }
    sent = true;
    const tab = coming();
    if (!id && tab && !(await tab)) return;
    await attempt("Couldn't open that address", () =>
      props.actions.navigateInput(text, id ?? focusedTabId()),
    );
  };
  const onTab = (what: "back" | "forward" | "reload" | "stop", id = focusedTabId()) => {
    if (id && (runtime[id]?.url ?? tabs.find((t) => t.id === id)?.url) !== NEW_TAB)
      void attempt("The page didn't respond", () => props.actions[what](id));
  };
  const closeTab = (id = focusedTabId()) => {
    if (id) void attempt("Couldn't close that tab", () => props.actions.closeTab(id));
  };
  const reopenTab = () =>
    void attempt("Couldn't reopen the last closed tab", async () => {
      const before = session.activeTabId;
      await props.actions.reopenTab();
      if (building() && newBuild() && session.activeTabId !== before) revealBrowser();
    });
  const toggleBookmark = async () => {
    const id = focusedTabId();
    if (!id) return;
    await attempt("Couldn't change the bookmark", async () => {
      await props.actions.toggleBookmark(id);
      await refreshBookmarks();
    });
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

  /** Browse and Research decide whether the tabs fit beside a panel. */
  const rail = {
    isOpen: () => panels().railOpen,
    toggle: () => patchPanels({ railOpen: !panels().railOpen }),
  };
  /** Whether Browse and Research show a panel. In a narrow window it is not what is saved. */
  const side = { shown: (_panel: PanelName): boolean => false };
  const railOpen = () => {
    if (arrangement().compact) return peek() !== null;
    return building() ? panels().railOpen : rail.isOpen();
  };
  const toggleRail = () => {
    // A compact sidebar is only ever brought out for a moment.
    if (building() && newBuild()) toggleBuildSidebar();
    else if (arrangement().compact) setPeek((was) => (was ? null : "keys"));
    else if (building()) patchPanels({ railOpen: !panels().railOpen });
    else rail.toggle();
  };

  /** Brings the conversation forward with the message box ready. */
  const askNagi = () => {
    if (settings() && !settings()?.general.askHintSeen) {
      void saveSection("general", { askHintSeen: true });
    }
    if (building() && newBuild()) return void call("t3_focus").catch(() => {});
    if (building()) showTalk();
    else showPanel("agent");
    focusComposer();
  };
  /**
   * Shows the conversation that `work` makes. It has the keyboard, unless the person has
   * begun to write somewhere else in the meantime.
   */
  const askAfter = async (work: () => Promise<unknown>) => {
    const began = performance.now();
    await work();
    if (!movedOn(began)) return askNagi();
    if (building()) showTalk();
    else showPanel("agent");
  };
  const newTalk = async () => {
    const here = workspace();
    if (!building() || !newBuild() || !here)
      return askAfter(() => attempt("Couldn't start a conversation", newThread));
    await attempt("Couldn't start a conversation", () => newInBuild(here.id));
  };

  const openFolder = async () => {
    const picked = await pickFolder();
    if (picked) {
      await attempt(`Couldn't open ${picked.name}`, () => props.actions.openWorkspace(picked));
    }
  };
  const openSample = async () => {
    await openSampleWorkspace(props.actions);
  };
  const closeProject = () =>
    void attempt("Couldn't close the project", () => props.actions.closeWorkspace());

  /**
   * The split view belongs to Browse and Research, which know how much room
   * there is. They hand their controls over here for shortcuts and commands.
   */
  const split = { isOn: () => false, toggle: () => {} };

  return {
    actions: props.actions,
    openSettings: () => props.onSettings(),
    palette,
    setPalette,
    trusting,
    askTrust: () => setTrusting(workspace()),
    closeTrust: () => setTrusting(null),
    building,
    panels,
    sorted,
    tab,
    live,
    url,
    bookmarked,
    project: () => workspace(),
    focusAddress,
    revealBrowser,
    bar,
    setBar,
    toggleBeside,
    selectTab,
    newTab,
    /** True until a new tab that was asked for is here. */
    coming: () => coming() !== null,
    openSite,
    navigate,
    onTab,
    closeTab,
    reopenTab,
    toggleBookmark,
    nthTab,
    cycleTab,
    rail,
    railOpen,
    toggleRail,
    askNagi,
    askAfter,
    newTalk,
    /** What the page can be asked for, from the palette, its menu and the conversation. */
    page: createPageActions({
      ...{ actions: () => props.actions, askNagi, trust: setTrusting },
      openFolder: () => void openFolder(),
      openSample: () => void openSample(),
    }),
    /** For something that is already prepared. Without a project it asks for one first. */
    continueInBuild: () =>
      isBrowsing(workspace()) ? askProjectForBuild(takePrepared()) : goToBuild(focusComposer),
    openFolder,
    openSample,
    closeProject,
    split,
    side,
  };
}

export type ShellController = ReturnType<typeof createShell>;
