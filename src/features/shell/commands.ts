/**
 * The command palette, one short list per subject. To add commands, write a
 * function that returns them and put it in `shellCommands`.
 */
import { runtime, session, workspace, workspaces } from "../../lib/app-state";
import type { BuildTool } from "../../lib/contracts";
import { elsewhere, isMain, MODES, tabsOnly } from "../../lib/windows";
import type { Command } from "../../ui";
import { addAnApp, apps, openApp, setShown } from "../apps";
import { openFind } from "../browser/find";
import { zoomed, zoomOf, zoomPage } from "../browser/zoom";
import { conversation, openThread } from "../conversation";
import { newIncognito } from "../incognito/open";
import {
  addPage,
  cards,
  cardsProject,
  loadedProject,
  nameOf,
  notebooks,
  openToday,
} from "../notebook";
import { managerName, openManager } from "../passwords/manager";
import { collecting } from "../research";
import { openSettings } from "../settings/state";
import {
  iconOf,
  lookOf,
  setArranging,
  setEditing,
  spaceHere,
  spaceOf,
  spaces,
} from "../spaces/state";
import { newNote, openNote, openWall } from "../sticky";
import { newBuild } from "../t3";
import { showTasks, write } from "../tasks/state";
import { openAside } from "../windows/carry";
import { modeItems } from "../windows/ModeSwitch";
import type { ShellController } from "./controller";
import { attempt, bookmarks } from "./data";
import { layoutCommands } from "./layout-menu";
import { LAYOUTS, layoutOf } from "./layouts";
import { askMove, canMove } from "./move";
import { goToLayout } from "./navigate";
import { keysOf, type ShortcutId } from "./shortcuts";
import { siteName } from "./sites";
import { tabTitle } from "./tab-title";
import {
  frameOf,
  reopenToolTab,
  setGoToFileOpen,
  setScriptsOpen,
  setSearchFilesOpen,
  TOOLS,
  toggleDetailsCard,
  toggleMaximizePanel,
  toggleRightPanel,
  toggleTerminalDrawer,
} from "./tools";
import {
  arrangement,
  closeTool,
  fitsBeside,
  openTool,
  pageBeside,
  setNarrowPane,
  setPanelOpen,
  showNotebook,
  showPanel,
} from "./view";
import { cameFrom, enterMode, enterProject, goBack } from "./way-back";
import { isBrowsing } from "./workspaces";

type Source = (shell: ShellController) => Command[];

const action = (
  id: string,
  label: string,
  run: () => void,
  extra: Partial<Command> = {},
): Command => ({ id, group: "Actions", label, run, ...extra });

const tabCommands: Source = (shell) =>
  shell.sorted().map((t) => ({
    id: t.id,
    group: "Tabs",
    label: tabTitle(t),
    detail: siteName(runtime[t.id]?.url ?? t.url),
    icon: "browse" as const,
    run: () => shell.selectTab(t.id),
  }));

const pageCommands: Source = (shell) => [
  action("incognito", "New incognito window", () => newIncognito(), {
    icon: "incognito",
    keys: keysOf("incognito"),
  }),
  action("new", "New tab", () => void shell.newTab(), { icon: "plus", keys: keysOf("newTab") }),
  action("reopen", "Reopen closed tab", shell.reopenTab, {
    icon: "reload",
    keys: keysOf("reopenTab"),
  }),
  ...(shell.tab() && !(tabsOnly() && shell.sorted().length < 2)
    ? [
        action(
          "tab-aside",
          "Move tab to a new window",
          () => void openAside({ kind: "tab", id: shell.tab()?.id ?? "" }),
          { icon: "popout" },
        ),
      ]
    : []),
  ...(shell.building()
    ? fitsBeside()
      ? [
          action(
            "beside",
            pageBeside() ? "Hide the page beside Build" : "Show a page beside Build",
            shell.toggleBeside,
            { icon: "split", keys: keysOf("split") },
          ),
        ]
      : []
    : [
        action(
          "split",
          shell.split.isOn() ? "Close split view" : "Split view",
          () => shell.split.toggle(),
          { icon: "split", keys: keysOf("split") },
        ),
      ]),
];

/** What to do with the page on screen. First in the list, because it is what the person is looking at. */
const readingCommands: Source = (shell) => {
  const { page } = shell;
  const command = (id: string, label: string, run: () => void, extra: Partial<Command> = {}) => ({
    ...{ id, group: "This page", label, run },
    ...extra,
  });
  const tabId = page.tabId();
  if (!tabId) return [];
  const research = collecting();
  return [
    command("summarize", "Summarize this page", () => page.ask("summarize"), { icon: "file" }),
    command("ask-page", "Ask about this page", () => page.ask("ask"), { icon: "agent" }),
    command("explain", "Explain selection", () => page.ask("explain"), { icon: "research" }),
    ...(page.others().length > 0
      ? [command("compare", "Compare tabs…", page.chooseTabs, { icon: "split" })]
      : []),
    command("find", "Find in page", () => openFind(tabId), {
      icon: "search",
      keys: keysOf("find"),
    }),
    command("zoom-in", "Zoom in", () => zoomPage("in", tabId), {
      icon: "plus",
      keys: keysOf("zoomIn"),
    }),
    command("zoom-out", "Zoom out", () => zoomPage("out", tabId), {
      icon: "minus",
      keys: keysOf("zoomOut"),
    }),
    ...(zoomed(tabId)
      ? [
          command("zoom-reset", "Reset zoom", () => zoomPage("reset", tabId), {
            icon: "fit",
            detail: zoomOf(tabId),
            keys: keysOf("zoomReset"),
          }),
        ]
      : []),
    command("keep", "Keep in notebook", page.keep, { icon: "notebook" }),
    ...(research
      ? [
          command("collect", `Add to “${research.title}”`, () => research.add(tabId), {
            icon: "research",
          }),
        ]
      : []),
  ];
};

/** Side panels in Browse and Research, tools in Build. */
const surfaceCommands: Source = (shell) => {
  // Build has a list of its own for its files, terminals and panels.
  if (shell.building() && newBuild()) return [];
  if (shell.building()) {
    const f = frameOf();
    const open = session.buildTool;
    return [
      action("go-to-file", "Go to file", () => setGoToFileOpen(true), {
        icon: "file",
        keys: keysOf("buildGoToFile"),
      }),
      action("search-project", "Search project contents", () => setSearchFilesOpen(true), {
        icon: "search",
        keys: keysOf("buildSearchFiles"),
      }),
      action(
        "toggle-terminal",
        f.terminalOpen ? "Hide terminal" : "Show terminal",
        toggleTerminalDrawer,
        { icon: "terminal", keys: keysOf("buildTerminal") },
      ),
      action(
        "toggle-panel",
        f.panelOpen ? "Hide right panel" : "Show right panel",
        toggleRightPanel,
        { icon: "panelRight", keys: keysOf("buildPanel") },
      ),
      action(
        "toggle-maximize",
        f.maximized ? "Restore right panel" : "Maximize right panel",
        toggleMaximizePanel,
        { icon: "maximize", keys: keysOf("buildMaximize") },
      ),
      action(
        "toggle-details",
        f.detailsOpen ? "Hide details card" : "Show details card",
        toggleDetailsCard,
        { icon: "panelDetails", keys: keysOf("buildDetails") },
      ),
      action("project-scripts", "Manage project scripts", () => setScriptsOpen(true), {
        icon: "play",
      }),
      ...(f.closed.length > 0
        ? [
            action("reopen-tool-tab", "Reopen closed tool tab", () => void reopenToolTab(), {
              icon: "reload",
              keys: keysOf("buildReopenTab"),
            }),
          ]
        : []),
      ...TOOLS.map((t) =>
        action(t.value, `Open ${t.label}`, () => openTool(t.value as BuildTool), {
          icon: t.icon,
          keys: t.value === "changes" ? keysOf("buildDiff") : undefined,
        }),
      ).filter((c) => c.id !== open),
      ...(open ? [action("close-tool", "Close right panel", closeTool, { icon: "close" })] : []),
    ];
  }
  return (
    [
      { panel: "notebook", name: "notebook", icon: "notebook" },
      { panel: "agent", name: "Ask Nagi", icon: "agent" },
    ] as const
  ).map((p) => {
    const shown = shell.side.shown(p.panel);
    return action(
      p.panel,
      `${shown ? "Hide" : "Show"} ${p.name}`,
      () => {
        if (!shown) return showPanel(p.panel);
        setNarrowPane("document");
        setPanelOpen(p.panel, false);
      },
      { icon: p.icon },
    );
  });
};

/** Shows the notebook once what was asked for is on its way there. */
const inNotebook = (kind: "today" | "new-page", work: () => Promise<boolean>) => {
  if (elsewhere("research", { kind, workspaceId: workspace()?.id })) return;
  void work().then((opened) => {
    if (opened) showNotebook();
  });
};

const notebookCommands: Source = () => [
  action("today", "Today's page", () => inNotebook("today", openToday), {
    icon: "notebook",
    detail: "Notebook",
  }),
  action(
    "new-page",
    "New page",
    () => inNotebook("new-page", () => addPage(session.openNotebookId)),
    {
      icon: "plus",
      detail: "Notebook",
    },
  ),
];

/** The pages of the project by title. Last in the list, so a command with the same name wins. */
const notePageCommands: Source = () => {
  const id = workspace()?.id;
  if (!id || cardsProject() !== id) return [];
  const books = new Map(
    loadedProject() === id ? notebooks.map((b) => [b.id, nameOf(b)] as const) : [],
  );
  return cards.flatMap((card) =>
    card.template
      ? []
      : {
          id: card.id,
          group: "Notebook pages",
          label: nameOf(card),
          // The sticky notes have a notebook that is not among the others.
          detail: books.get(card.notebookId) ?? (books.size ? "Notes" : undefined),
          icon: "notebook" as const,
          run: () => {
            showNotebook({ notebookId: card.notebookId, noteId: card.id });
          },
        },
  );
};

const stickyCommands: Source = () => [
  action("note", "Sticky note", () => void openNote(), { icon: "note", keys: keysOf("note") }),
  action("new-note", "New sticky note", newNote, { icon: "plus" }),
  ...(tabsOnly() ? [] : [action("notes", "All notes", () => openWall(), { icon: "note" })]),
];

const conversationCommands: Source = (shell) => [
  action("ask", "Ask Nagi", shell.askNagi, { icon: "agent", keys: keysOf("ask") }),
  ...(shell.building()
    ? []
    : [action("continue", "Continue in Build", shell.page.continueInBuild, { icon: "build" })]),
  ...(canMove()
    ? [action("move", "Move conversation to a project…", () => askMove(), { icon: "folder" })]
    : []),
  action("new-conversation", "New conversation", () => void shell.newTalk(), { icon: "plus" }),
  ...conversation.list.map((t) => ({
    id: t.id,
    group: "Conversations",
    label: t.title,
    detail: t.origin ? layoutOf(t.origin).label : "Earlier",
    icon: "agent" as const,
    run: () => {
      void shell.askAfter(() => attempt("Couldn't open that conversation", () => openThread(t.id)));
    },
  })),
];

const appCommands: Source = (shell) => [
  ...LAYOUTS.filter((l) => l.value !== session.layout).map((l) =>
    action(l.value, `Switch to ${l.label}`, () => void goToLayout(l.value), { icon: l.icon }),
  ),
  ...MODES.flatMap((mode) =>
    modeItems(mode).flatMap((item) =>
      typeof item === "object" && "label" in item && item.onSelect
        ? [action(`window-${mode}`, item.label, item.onSelect, { icon: item.icon })]
        : [],
    ),
  ),
  shell.building() && newBuild()
    ? action("rail", "Show or hide sidebar", shell.toggleRail, {
        icon: "rail",
        keys: keysOf("rail"),
      })
    : action("rail", shell.railOpen() ? "Hide sidebar" : "Show sidebar", shell.toggleRail, {
        icon: "rail",
        keys: shell.building() || arrangement().compact ? keysOf("rail") : undefined,
      }),
  action("settings", "Settings", shell.openSettings, {
    icon: "settings",
    keys: keysOf("settings"),
  }),
  action("tasks", "Scheduled tasks", showTasks, { icon: "clock" }),
  action("task-new", "New scheduled task", () => write(), { icon: "clock" }),
  action("tools", "Tools for builds", () => openSettings("tools"), { icon: "tool" }),
  action("usage", "Usage and limits", () => openSettings("usage"), { icon: "clock" }),
  action("history", "Open history", () => openSettings("privacy", "history"), {
    icon: "history",
    keys: keysOf("history"),
  }),
  action("bookmarks", "Open bookmarks", () => openSettings("general", "bookmarks"), {
    icon: "star",
    keys: keysOf("bookmarks"),
  }),
  ...(managerName()
    ? [action("passwords", `Open ${managerName()}`, openManager, { icon: "lock" })]
    : []),
  action("downloads", "Show downloads", () => openSettings("general", "downloads"), {
    icon: "download",
  }),
];

/** Apps are in the main window only. */
const railCommands: Source = () => [
  action(
    "app-rail",
    apps().shown ? "Hide app rail" : "Show app rail",
    () => setShown(!apps().shown),
    { icon: "rail", keys: keysOf("appRail") },
  ),
  action("add-app", "Add an app to the rail", addAnApp, { icon: "plus" }),
  ...apps().items.map((app, i) =>
    action(`app-${app.id}`, `Open ${app.title}`, () => openApp(app.id), {
      keys: i < 9 ? keysOf(`app${i + 1}` as ShortcutId) : undefined,
    }),
  ),
];

const projectCommands: Source = (shell) => [
  {
    id: "open",
    group: "Projects",
    label: "Open folder…",
    icon: "folder",
    run: () => void shell.openFolder(),
  },
  {
    id: "sample",
    group: "Projects",
    label: "Try a sample project",
    icon: "research",
    run: () => void shell.openSample(),
  },
  ...(isMain()
    ? [
        {
          id: "close",
          group: "Projects",
          label: isBrowsing(shell.project()) ? "Go to the start screen" : "Close project",
          icon: "home" as const,
          run: shell.closeProject,
        },
      ]
    : []),
  ...workspaces()
    .filter((w) => w.id !== shell.project()?.id && !isBrowsing(w))
    .map((w) => ({
      id: w.id,
      group: "Projects",
      label: w.name,
      detail: [spaceOf(w)?.name, w.path].filter(Boolean).join(", "),
      icon: iconOf(lookOf(w.id)),
      run: () => void enterProject(w, shell.actions),
    })),
];

const modeCommands: Source = (shell) => {
  const before = cameFrom();
  return [
    ...(before
      ? [
          {
            ...{ id: "mode-before", group: "Modes", label: `Back to ${before.name}` },
            ...{ icon: "undo" as const, keys: keysOf("modeBefore") },
            run: () => void goBack(shell.actions),
          },
        ]
      : []),
    ...spaces().flatMap((s, i) =>
      s.id === spaceHere()?.id
        ? []
        : {
            ...{ id: `space-${s.id}`, group: "Modes", label: s.name, icon: iconOf(s) },
            keys: i < 9 ? keysOf(`mode${i + 1}` as ShortcutId) : undefined,
            run: () => void enterMode(s, shell.actions),
          },
    ),
    {
      ...{ id: "space-new", group: "Modes", label: "New mode…", icon: "plus" as const },
      run: () => void setEditing("new"),
    },
    {
      ...{ id: "space-arrange", group: "Modes", label: "Arrange modes…", icon: "layers" as const },
      run: () => void setArranging(true),
    },
  ];
};

const bookmarkCommands: Source = (shell) =>
  bookmarks().map((b) => ({
    id: b.id,
    group: "Bookmarks",
    label: b.title || siteName(b.url),
    detail: siteName(b.url),
    icon: "star" as const,
    run: () => void shell.newTab(b.url),
  }));

/** Tabs in a window of their own have the page to work with, and little else. */
const forTabs: Source = (shell) => {
  const id = shell.page.tabId();
  return [
    ...(id
      ? [
          {
            ...{ id: "find", group: "This page", label: "Find in page", icon: "search" as const },
            ...{ keys: keysOf("find"), run: () => openFind(id) },
          },
        ]
      : []),
    ...tabCommands(shell),
    ...pageCommands(shell),
    ...stickyCommands(shell),
    ...bookmarkCommands(shell),
  ];
};

export function shellCommands(shell: ShellController): Command[] {
  if (tabsOnly()) return forTabs(shell);
  return [
    readingCommands,
    tabCommands,
    pageCommands,
    surfaceCommands,
    notebookCommands,
    stickyCommands,
    conversationCommands,
    appCommands,
    ...(isMain() ? [railCommands] : []),
    layoutCommands,
    modeCommands,
    projectCommands,
    bookmarkCommands,
    notePageCommands,
  ].flatMap((source) => source(shell));
}
