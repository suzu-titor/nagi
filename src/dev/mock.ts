/**
 * MOCK BACKEND. Development only, never shipped.
 *
 * Lets `pnpm dev:ui` run in an ordinary browser with made-up data. main.tsx
 * loads it only when import.meta.env.DEV is true and Tauri is absent.
 *
 * Address options: ?state=first (no projects yet), ?state=welcome (never opened before, with
 * ?others=none for no other browser), ?theme=dark, ?greeting=plain, time or day,
 * ?now=2026-12-25T22:30 for the clock, ?weather=clear|cloudy|overcast|fog|rain|heavy|snow|thunder
 * with ?wind=30 for the sky over a chosen place,
 * ?clock=1, and ?open=browse|research|build to start inside a project.
 * ?lights=500 adds that many linked pages to the notebooks, ?links=none takes the links away.
 * ?notebooks=none, ?research=none and ?threads=none start without them, ?asks=1 shows a helper
 * waiting for permission, and ?tool=files|editor|changes|terminal|preview opens
 * that tool in Build. ?look=sakura, or any built-in theme, chooses that theme for light
 * and dark, and ?tab=filled opens a new tab page with several widgets on it. ?tabs=top puts tabs along the top.
 * ?tabs=left|right and ?compact=1 arrange the sidebar, ?apps=, ?ask= and ?notebook= take a side,
 * ?small=1 makes tabs compact, ?panels=agent,notebook opens them, and ?face=stacked, or any other,
 * chooses the clock. ?wall=sky puts the start screen's sky behind the new tab page.
 * ?groups=1 puts some of the tabs in groups, and ?full=1 fills one mode with 8 projects and 60 tabs.
 * ?buildpage=1 has the page of Build as a drawing, and ?buildpage=slow only after a while.
 * mock-pages.ts lists the options for what is on a page.
 */
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import type {
  Bookmark,
  Commands,
  GroupColor,
  NativeMenu,
  NativeMenuItem,
  SessionState,
  Settings,
  Tab,
  TabGroup,
  TabRuntime,
  Workspace,
} from "../lib/contracts";
import { normalizeFrame } from "../lib/prefs/frame";
import { greetingSky, SKY } from "../lib/prefs/sky";
import { defaultSession } from "../lib/session";
import { SETTINGS } from "../lib/settings";
import { appHandlers, mockApps } from "./mock-apps";
import { buildP1Handlers } from "./mock-build-p1";
import { buildP2Handlers } from "./mock-build-p2";
import { buildP3Handlers } from "./mock-build-p3";
import { buildP4Handlers } from "./mock-build-p4";
import { buildP6Handlers } from "./mock-build-p6";
import { buildP7Handlers } from "./mock-build-p7";
import { buildSpaceHandlers } from "./mock-build-space";
import { firstRunHandlers, followKeeper } from "./mock-first-run";
import { handoffHandlers } from "./mock-handoffs";
import { FILLED, HARBOUR, newtabHandlers, withFace, withSky } from "./mock-newtab";
import { notebookHandlers } from "./mock-notebook";
import { mockAi, pageHandlers } from "./mock-pages";
import { song } from "./mock-player";
import { researchHandlers } from "./mock-research";
import { settingsHandlers } from "./mock-settings";
import { spaceHandlers } from "./mock-spaces";
import { systemHandlers } from "./mock-system";
import { themeHandlers } from "./mock-themes";
import { threadHandlers } from "./mock-threads";
import { type Handlers, HOUR, id, now, start as options } from "./mock-tools";
import { windowHandlers } from "./mock-window";

export const MOCK_MARKER = "nagi-mock-backend";

const project = (name: string, folder: string, ago: number, trusted = true): Workspace => ({
  id: id("project"),
  name,
  path: `C:\\Projects\\${folder}`,
  trusted,
  createdAt: now - 900 * HOUR,
  lastOpenedAt: now - ago * HOUR,
});

const first = ["first", "welcome"].includes(options.get("state") ?? "");
let projects: Workspace[] = first
  ? []
  : [
      project("Tide tables", "tide-tables", 14),
      project("Lantern", "lantern", 30, false),
      project("Field recorder", "field-recorder", 76),
      project("Paper weights", "studio\\paper-weights", 200),
      project("Northbound", "northbound", 420),
      ...(options.has("full")
        ? [
            project("Workshop shelves", "workshop-shelves", 500),
            project("Recipes from the coast", "recipes", 600),
            project("Parser", "parser", 700),
          ]
        : []),
    ];
const [tide] = projects;

const tab = (
  workspaceId: string,
  title: string,
  url: string,
  position: number,
  pinned = false,
): Tab => ({
  id: id("tab"),
  workspaceId,
  url,
  title,
  position,
  pinned,
  scrollY: 0,
  lastActiveAt: now - position * HOUR,
});
let tabs: Tab[] = tide
  ? [
      tab(tide.id, "Harmonic constituents", "https://ocean.example.org/tides/harmonics", 0, true),
      tab(tide.id, "How tide predictions work", "https://ocean.example.org/tides/predictions", 1),
      tab(tide.id, "Station data format", "https://data.example.net/stations/format", 2),
      tab(
        tide.id,
        "Canvas line charts, step by step",
        "https://charts.example.com/canvas/lines",
        3,
      ),
      tab(tide.id, "Tide tables preview", "http://localhost:5173/", 4),
    ]
  : [];
// The other projects have tabs of their own, seen when they are unfolded.
const OTHERS = [
  ["Trail map tiles", "https://maps.example.org/tiles"],
  ["Lamp shade patterns", "https://craft.example.net/shades"],
  ["Weather for the ridge", "https://weather.example.org/ridge"],
  ["Forum: quiet motors", "https://forum.example.com/motors"],
  ["Sample rates explained", "https://audio.example.org/rates"],
  ["Order 2210", "https://shop.example.com/orders"],
  ["Opening hours", "https://library.example.org/hours"],
  ["Glossary", "https://words.example.net/"],
] as const;
projects.slice(1).forEach(({ id }, n) => {
  const many = options.has("full") ? 5 + ((n * 3) % 8) : 2 + (n % 3);
  for (let i = 0; i < many; i += 1) {
    const [title, url] = OTHERS[(n + i) % OTHERS.length] ?? OTHERS[0];
    tabs.push(tab(id, title, url, i));
  }
});
const closed: Tab[] = [];
let tabGroups: TabGroup[] = [];
// ?groups=1 puts some of the tabs in groups.
if (tide && new URLSearchParams(location.search).has("groups")) {
  tabGroups = [
    ["Tide data", "green"],
    ["Charts", "purple"],
  ].map(([name, color]) => ({
    ...{ id: id("group"), workspaceId: tide.id, name: name as string, collapsed: false },
    color: color as GroupColor,
  }));
  tabs.slice(0, 4).forEach((t, i) => {
    t.groupId = [null, tabGroups[0]?.id, tabGroups[0]?.id, tabGroups[1]?.id][i] ?? null;
  });
}

const bookmark = (
  workspaceId: string | null,
  title: string,
  url: string,
  ago: number,
): Bookmark => ({
  id: id("bookmark"),
  workspaceId,
  title,
  url,
  folder: [],
  createdAt: now - ago * HOUR,
});
let bookmarks: Bookmark[] = tide
  ? [
      bookmark(
        tide.id,
        "How tide predictions work",
        "https://ocean.example.org/tides/predictions",
        20,
      ),
      bookmark(tide.id, "Station data format", "https://data.example.net/stations/format", 40),
      bookmark(null, "Colour contrast checker", "https://contrast.example.com/", 90),
    ]
  : [];

const site = (title: string, url: string) => ({ id: id("site"), title, url });
const look = options.get("look") ?? "";
let settings: Settings = {
  ...SETTINGS,
  welcomed: options.get("state") !== "welcome",
  ai: mockAi,
  look: { ...SETTINGS.look, lightTheme: look, darkTheme: look },
  frame: {
    ...SETTINGS.frame,
    ...normalizeFrame({
      ...SETTINGS.frame,
      // ?tabs=left|top|right, and &sidebar=right with the tabs on top.
      tabs: options.get("tabs") ?? undefined,
      sidebar: options.get("sidebar") ?? "left",
      apps: options.get("apps") ?? SETTINGS.frame.apps,
      ask: options.get("ask") ?? SETTINGS.frame.ask,
      notebook: options.get("notebook") ?? SETTINGS.frame.notebook,
      compact: options.get("compact") === "1",
      compactTabs: options.get("small") === "1",
    }),
  },
  newTab: withSky(
    withFace(options.get("tab") === "filled" ? FILLED : SETTINGS.newTab, options.get("face")),
    options.get("wall") === "sky",
  ),
  theme: options.get("theme") === "dark" ? "dark" : options.get("theme") ? "light" : "system",
  greeting: greetingSky(options.get("greeting")),
  sky: { ...SKY, place: options.get("weather") ? HARBOUR : null },
  reduceTransparency: false,
  showClock: options.get("clock") === "1",
  searchUrl: "https://duckduckgo.com/?q=%s",
  shortcuts: [
    site("Reference", "https://reference.example.org/"),
    site("Packages", "https://packages.example.com/"),
    site("Type samples", "https://type.example.net/"),
    site("Weather", "https://weather.example.org/"),
  ],
  pinnedSites: [
    site("Issue board", "https://board.example.com/"),
    site("Mail", "https://mail.example.com/"),
  ],
  suspendAfterMinutes: 30,
  apps: mockApps,
};

const sessions = new Map<string, SessionState>();
if (tide) {
  const session = defaultSession();
  const layout = options.get("open");
  if (layout === "research" || layout === "build") session.layout = layout;
  session.activeTabId = tabs[1]?.id ?? null;
  if (options.get("tab")) {
    const fresh = tab(tide.id, "", "nagi:newtab", 5);
    tabs.push(fresh);
    session.activeTabId = fresh.id;
  }
  session.activeFile = session.layout === "build" ? "src/tide.ts" : null;
  session.buildTool = (options.get("tool") as SessionState["buildTool"]) ?? null;
  if (options.get("split") === "1") session.splitTabId = tabs[2]?.id ?? null;
  // ?panels=agent,notebook opens those, the first one last.
  const panels = options.get("panels")?.split(",");
  if (panels) {
    for (const layout of [session.panels.browse, session.panels.research]) {
      layout.rightPanel = panels[0] as "agent" | "notebook";
      layout.otherPanel = (panels[1] as "agent" | "notebook" | undefined) ?? null;
    }
  }
  sessions.set(tide.id, session);
}

const find = <T extends { id: string }>(list: T[], wanted: string): T => {
  const item = list.find((i) => i.id === wanted);
  if (!item) throw { code: "not_found", message: "That item no longer exists." };
  return item;
};
const mine = (workspaceId: string) =>
  tabs.filter((t) => t.workspaceId === workspaceId).sort((a, b) => a.position - b.position);

const titles = new Map<string, string>();
/** Pretends to load a page, then reports it the way the core does. */
function visit(target: Tab, url: string, delay = 500): void {
  target.url = url;
  const state = (loading: boolean): TabRuntime => ({
    id: target.id,
    url,
    title: loading ? "" : (titles.get(url) ?? new URL(url).hostname),
    favicon: null,
    loading,
    canGoBack: true,
    canGoForward: false,
    live: true,
    audible: false,
    zoom: 1,
    error: null,
  });
  void emit("browser:tab", state(true));
  setTimeout(() => void emit("browser:tab", state(false)), delay);
}
for (const t of tabs) titles.set(t.url, t.title);

const browsing: Workspace = {
  id: "browsing",
  name: "Internet",
  path: null,
  trusted: false,
  createdAt: now,
  lastOpenedAt: now,
};
const known = projects.map((p) => p.id);
const pages = pageHandlers(() => tabs, tabs[1]?.id ?? "");

const books = notebookHandlers(known);
const baseThreads = threadHandlers(known, tabs[1]);
const p1Threads: Handlers = {
  ...baseThreads,
  ...buildP1Handlers(baseThreads, {
    list: () => projects,
    add: (w) => {
      projects = [w, ...projects];
    },
  }),
};
const p3 = buildP3Handlers(p1Threads, tide?.id);
if (tide && p3.initialThreadId) {
  const s = sessions.get(tide.id);
  if (s) s.talks.build.threadId = p3.initialThreadId;
}
const handlers: Handlers = {
  ...books,
  ...handoffHandlers(),
  ...researchHandlers(known, books),
  ...p1Threads,
  ...buildP2Handlers(p1Threads),
  ...p3.handlers,
  ...buildP6Handlers,
  ...buildP7Handlers(tide?.id),
  ...pages.handlers,
  ...buildP4Handlers,
  ...systemHandlers(() => settings, tide?.id ?? null),
  ...themeHandlers,
  ...settingsHandlers,
  ...newtabHandlers(closed),
  ...windowHandlers(),
  ...buildSpaceHandlers(),
  ...appHandlers(),
  ...spaceHandlers({
    browsing,
    projects: () => projects,
    add: (home) => {
      projects = [...projects, home];
    },
    tabs: () => tabs,
    groups: () => tabGroups,
    together: options.has("full"),
  }),
  workspace_browsing: () => browsing,
  workspace_list: () => projects,
  workspace_open_folder: ({ path }) => {
    const known = projects.find((p) => p.path === path);
    if (known) return known;
    const added = project("Harbour lights", "harbour-lights", 0, false);
    projects = [added, ...projects];
    return added;
  },
  workspace_create_sample: () => {
    const sample = project("Sample project", "nagi-sample", 0, false);
    projects = [sample, ...projects];
    tabs.push(tab(sample.id, "New tab", "nagi:newtab", 0));
    return sample;
  },
  workspace_touch: ({ id }) => {
    const target = id === browsing.id ? browsing : find(projects, id);
    target.lastOpenedAt = Date.now();
    return { ...target };
  },
  workspace_set_trusted: ({ id, trusted }) => {
    projects = projects.map((p) => (p.id === id ? { ...p, trusted } : p));
    return find(projects, id);
  },
  workspace_forget: ({ id }) => {
    projects = projects.filter((p) => p.id !== id);
    return null;
  },
  session_load: ({ workspaceId }) => sessions.get(workspaceId) ?? null,
  session_save: ({ workspaceId, state }) => {
    sessions.set(workspaceId, state);
    return null;
  },
  app_ready: () => null,
  app_appearance: () => null,
  storage_recovery: () => null,
  migration_notice: () => null,
  settings_load: () => settings,
  settings_save: (args) => {
    settings = args.settings;
    followKeeper(settings.privacy.passwords);
    return null;
  },
  tab_list: ({ workspaceId }) => {
    pages.load(workspaceId);
    return mine(workspaceId);
  },
  tab_create: ({ workspaceId, url }) => {
    const position = Math.max(-1, ...mine(workspaceId).map((t) => t.position)) + 1;
    const added = tab(workspaceId, "", url, position);
    added.lastActiveAt = Date.now();
    tabs.push(added);
    return added;
  },
  tab_close: ({ id }) => {
    closed.push(find(tabs, id));
    tabs = tabs.filter((t) => t.id !== id);
    return null;
  },
  tab_reopen: ({ id }) => {
    const at = id ? closed.findIndex((t) => t.id === id) : closed.length - 1;
    const [last] = at < 0 ? [] : closed.splice(at, 1);
    if (last) tabs.push(last);
    return last ?? null;
  },
  tab_reorder: ({ ids, groups }) => {
    ids.forEach((id, position) => {
      const moved = find(tabs, id);
      moved.position = position;
      if (groups) moved.groupId = groups[position] ?? null;
    });
    return null;
  },
  tab_set_sound: ({ id, volume, muted }) => {
    Object.assign(find(tabs, id), { volume, muted });
    return true;
  },
  tab_media: () => song(),
  tab_media_act: ({ act, to }) => song(act, to),
  tab_group_list: ({ workspaceId }) => tabGroups.filter((g) => g.workspaceId === workspaceId),
  tab_group_create: ({ workspaceId, color }) => {
    const made: TabGroup = { id: id("group"), workspaceId, name: "", color, collapsed: false };
    tabGroups.push(made);
    return { ...made };
  },
  tab_group_save: ({ id, ...change }) => {
    Object.assign(find(tabGroups, id), change);
    return null;
  },
  tab_group_remove: ({ id }) => {
    tabGroups = tabGroups.filter((g) => g.id !== id);
    for (const tab of tabs) if (tab.groupId === id) tab.groupId = null;
    return null;
  },
  bookmark_list: ({ workspaceId }) =>
    bookmarks.filter((b) => b.workspaceId === workspaceId || b.workspaceId === null),
  bookmark_add: ({ workspaceId, url, title }) => {
    const added = bookmark(workspaceId, title, url, 0);
    bookmarks = [added, ...bookmarks];
    return added;
  },
  bookmark_remove: ({ id }) => {
    bookmarks = bookmarks.filter((b) => b.id !== id);
    return null;
  },
  bookmark_remove_many: ({ ids }) => {
    bookmarks = bookmarks.filter((b) => !ids.includes(b.id));
    return null;
  },
  ...firstRunHandlers(
    () => settings,
    (title, url, folder) => {
      bookmarks.push({ ...bookmark(null, title, url, 24 * 40), folder });
    },
  ),
  menu_done: () => null,
  browser_navigate: ({ id, url }) => {
    visit(find(tabs, id), url);
    return null;
  },
  browser_trail: ({ id }) => ({
    at: 1,
    pages: [
      { entry: 1, title: "Harbour office", url: "https://harbour.example.org/" },
      { entry: 2, title: "", url: find(tabs, id).url },
    ],
  }),
  browser_go_to: () => null,
  browser_tool: () => null,
  browser_open_outside: () => null,
  browser_go_anyway: () => null,
  browser_site: () => ({ cookies: 12 }),
  browser_clear_site: () => null,
  browser_reload: ({ id }) => {
    const target = find(tabs, id);
    visit(target, target.url);
    return null;
  },
};

/** Stands in for WebView2, which asks Nagi to draw each right click it has not taken. */
function rightClick(event: MouseEvent): void {
  if (event.defaultPrevented) return;
  event.preventDefault();
  const target = event.target as HTMLElement;
  const editable = !!target.closest("input, textarea, [contenteditable=true]");
  const selection = String(window.getSelection() ?? "");
  const row = (name: string, label: string, enabled = true): NativeMenuItem => ({
    ...{ id: 1, name, label, shortcut: "", checked: false, children: [] },
    kind: "command",
    enabled,
  });
  const spelling = target.matches("textarea")
    ? [row("spellcheck", "harbour"), row("spellcheck", "harbours")]
    : [];
  const items = editable
    ? [
        ...spelling,
        row("undo", "Undo", false),
        row("redo", "Redo", false),
        row("cut", "Cut"),
        row("copy", "Copy"),
        row("paste", "Paste"),
        row("selectAll", "Select all"),
      ]
    : [row("copy", "Copy")];
  const asked: NativeMenu = {
    token: 1,
    page: null,
    items: [...items, row("inspectElement", "Inspect")],
    x: event.clientX,
    y: event.clientY,
    editable,
    selection,
    link: target.closest("a")?.href ?? null,
    still: null,
  };
  void emit("menu:open", asked);
}

export function installMock(): void {
  document.title = "nagi (mock data)";
  document.documentElement.dataset.mock = MOCK_MARKER;
  mockIPC(
    (command, args) => {
      if (command === "plugin:dialog|open") return "C:\\Projects\\harbour-lights";
      const handler = handlers[command as keyof Commands] as ((a: unknown) => unknown) | undefined;
      if (handler) {
        const said = handler(args);
        return said instanceof Promise ? said : structuredClone(said);
      }
      // Native surfaces have nothing to do here.
      if (command.startsWith("browser_")) return null;
      throw { code: "mock", message: `The mock backend has no answer for ${command}.` };
    },
    { shouldMockEvents: true },
  );
  window.addEventListener("contextmenu", rightClick);
  console.info("Using the mock backend with made-up data. Nothing is saved.");
}
