/** What the rail and its panel are doing, and the things a person can ask of an app. */
import { createEffect, createMemo, createSignal, onCleanup, on as track } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { settings, workspace } from "../../lib/app-state";
import type { AppEntry, AppState } from "../../lib/commands/apps";
import type { PermissionRequest } from "../../lib/commands/system";
import { call, on } from "../../lib/ipc";
import { APPS, type Apps, type SideApp } from "../../lib/prefs/apps";
import { isMain } from "../../lib/windows";
import { showToast } from "../../ui";
import { saveSection } from "../shell/data";
import { GUTTER } from "../shell/panels";
import { bindShortcuts, keysOf, runCombo, shortcutFor } from "../shell/shortcuts";
import { canAdd, moved, panelFit, RAIL, saysUnread } from "./model";

/** Apps live in the main window. The others have no rail for them. */
export const apps = (): Apps => {
  const all = settings()?.apps ?? APPS;
  return isMain() ? all : { ...all, shown: false };
};
export const appById = (id: string | null) => apps().items.find((app) => app.id === id);
export const saveApps = (patch: Partial<Apps>) => saveSection("apps", patch);

/** Pages as the core reports them. */
export const [live, setLive] = createStore<Record<string, AppState>>({});
/** What sites are asking to use, the oldest first. A call asks for two things at once. */
export const [asks, setAsks] = createStore<PermissionRequest[]>([]);
export const askOf = (id: string) => asks.find((ask) => ask.tabId === id);
/** Whether the rail that hides itself is out over the page. */
export const [railOut, setRailOut] = createSignal(false);
/** What the panel beside the rail shows: an app, the list to add one from, or nothing. */
export const [panel, setPanel] = createSignal<{ app: string } | "add" | null>(null);
export const openId = (): string | null => {
  const shown = panel();
  return shown && shown !== "add" ? shown.app : null;
};

/** What the desk's margins, the rail and its panel take of the window's width from the layout. */
export function dockWidth(window: number, open = panel() !== null): number {
  // A rail out of sight leaves only its sliver, which is the margin itself.
  if (!apps().shown || (apps().autoHide && !open)) return GUTTER * 2;
  const rail = RAIL + GUTTER;
  if (!open) return rail;
  const sized = panelFit(window, appById(openId())?.width);
  return sized.alone ? rail : rail + sized.width + GUTTER;
}

const [waiting, setWaiting] = createSignal<ReadonlySet<string>>(new Set<string>());
const mark = (id: string, on: boolean) => {
  if (waiting().has(id) === on) return;
  const next = new Set(waiting());
  if (on) next.add(id);
  else next.delete(id);
  setWaiting(next);
};
/** Something is waiting in an app that is not being looked at. */
export const unread = (app: SideApp) =>
  openId() !== app.id &&
  (waiting().has(app.id) || saysUnread(live[app.id]?.title ?? "", app.known));

export function openApp(id: string): void {
  if (!apps().shown) void saveApps({ shown: true });
  if (live[id]?.popped) {
    // Already on screen in its own window, which comes to the front.
    void call("apps_open", { id, bounds: { x: 0, y: 0, width: 1, height: 1 } }).catch(() => {});
  } else setPanel({ app: id });
  mark(id, false);
}
export const closePanel = () => setPanel(null);
export const toggleApp = (id: string) => (openId() === id ? closePanel() : openApp(id));
export const toggleAdd = () => setPanel(panel() === "add" ? null : "add");
/** Shows the rail, if it is hidden, with the list of what can go on it. */
export function addAnApp(): void {
  if (!apps().shown) void saveApps({ shown: true });
  setPanel("add");
}

export function setShown(shown: boolean): void {
  void saveApps({ shown });
  // An empty rail opens on the list of what can go on it.
  if (shown && !apps().items.length) setPanel("add");
  if (shown) return;
  closePanel();
  const keys = keysOf("appRail");
  showToast(keys ? `App rail hidden. ${keys} brings it back.` : "App rail hidden.", {
    action: { label: "Undo", run: () => void saveApps({ shown: true }) },
  });
}

/** Opens the app at this place on the rail, or closes it if it is already open. */
export function nthApp(n: number): boolean {
  const app = apps().items[n - 1];
  if (!app) return false;
  toggleApp(app.id);
  return true;
}

export function addApp(app: SideApp): void {
  if (!canAdd(apps().items)) {
    showToast("The rail is full. Remove an app to add another.");
    return;
  }
  void saveApps({ items: [...apps().items, app], shown: true });
  setPanel({ app: app.id });
}

export function removeApp(id: string): void {
  const at = apps().items.findIndex((app) => app.id === id);
  const app = apps().items[at];
  if (!app) return;
  if (openId() === id) closePanel();
  void saveApps({ items: apps().items.filter((a) => a.id !== id) });
  showToast(`Removed ${app.title}`, {
    key: "app-removed",
    action: {
      label: "Undo",
      run: () => {
        const now = apps().items;
        if (now.some((a) => a.id === id)) return;
        void saveApps({ items: [...now.slice(0, at), app, ...now.slice(at)] });
      },
    },
  });
}

export function changeApp(id: string, patch: Partial<SideApp>): void {
  void saveApps({ items: apps().items.map((a) => (a.id === id ? { ...a, ...patch } : a)) });
}

export function moveApp(id: string, to: number): boolean {
  const items = moved(apps().items, id, to);
  if (items) void saveApps({ items });
  return !!items;
}

/** How a link leaves an app. Set by the window, which knows how to show a tab. */
let openTab: (url: string) => unknown = () => {};

export function openAsTab(id: string): void {
  const url = live[id]?.url || appById(id)?.url;
  if (!url) return;
  if (openId() === id) closePanel();
  openTab(url);
}

const problem = (text: string) => () => showToast(text, { error: true });
export const reloadApp = (id: string) =>
  void call("apps_reload", { id }).catch(problem("Couldn't reload that app."));
export const popOut = (id: string) =>
  void call("apps_pop_out", { id }).catch(problem("Couldn't open that window."));
export const popIn = (id: string) =>
  void call("apps_pop_in", { id })
    .then(() => setPanel({ app: id }))
    .catch(problem("Couldn't bring that app back."));

const dropAsk = (requestId: string) =>
  setAsks((all) => all.filter((ask) => ask.requestId !== requestId));

export async function answer(id: string, allow: boolean, remember: boolean): Promise<void> {
  const ask = askOf(id);
  if (!ask) return;
  dropAsk(ask.requestId);
  await call("permission_respond", { requestId: ask.requestId, allow, remember }).catch(
    problem("Couldn't answer the site. Reload it and try again."),
  );
}

/** A key pressed while an app's page had the keyboard. */
function fromApp(id: string, combo: string) {
  const action = shortcutFor(combo);
  if (action === "reload") return reloadApp(id);
  if (action === "back") return void call("apps_back", { id }).catch(() => {});
  if (action === "forward") return void call("apps_forward", { id }).catch(() => {});
  // The rail's own keys work from a window of its own too.
  if (action?.startsWith("app")) return void runCombo(combo);
  if (live[id]?.popped) {
    if (action === "closeTab") popIn(id);
    return;
  }
  if (action === "closeTab") {
    closePanel();
    void call("browser_focus_ui").catch(() => {});
  } else runCombo(combo);
}

const toEntry = ({ id, title, url, background, notify, muted }: SideApp): AppEntry => ({
  id,
  title,
  url,
  background,
  notify,
  muted,
});

function heard(state: AppState) {
  const was = live[state.id]?.live;
  setLive(state.id, reconcile(state));
  // A page that closed itself leaves nothing for the panel to show.
  if (openId() === state.id && (state.popped || (was && !state.live))) closePanel();
  const app = appById(state.id);
  if (app && !app.known && state.favicon && state.favicon !== app.icon) {
    changeApp(app.id, { icon: state.favicon });
  }
}

let sync: Promise<unknown> = Promise.resolve();
/** Resolves once the core has the saved list. */
export const synced = () => sync;

/** Keeps the core in step with the saved list and listens to the apps. */
export function useApps(options: { openTab: (url: string) => unknown }): void {
  openTab = options.openTab;
  const entries = createMemo(() =>
    settings() ? JSON.stringify(apps().items.map(toEntry)) : undefined,
  );
  // Without apps there is nothing to say, until the last one is taken away.
  let told = false;
  createEffect(
    track(entries, (list) => {
      if (list === undefined || (list === "[]" && !told)) return;
      told = true;
      sync = call("apps_sync", { apps: JSON.parse(list) as AppEntry[] })
        .then((states) =>
          setLive(reconcile(Object.fromEntries(states.map((state) => [state.id, state])))),
        )
        .catch(problem("Couldn't start your apps."));
    }),
  );

  const stops = [
    on("apps:state", heard),
    on("apps:link", ({ id, url }) => {
      if (openId() === id && !appById(id)?.pinned) closePanel();
      openTab(url);
    }),
    on("apps:shortcut", ({ id, combo }) => fromApp(id, combo)),
    on("apps:page-focused", () => {
      const id = openId();
      if (id && !appById(id)?.pinned) closePanel();
    }),
    on("apps:notification", ({ id, title, body }) => {
      const app = appById(id);
      if (!app) return;
      if (openId() !== id) mark(id, true);
      const said = [title, body].filter(Boolean).join(": ");
      showToast(`${app.title}. ${said}`, {
        action: {
          label: "Open",
          run: () => {
            openApp(id);
            void call("apps_notification_clicked", { id }).catch(() => {});
          },
        },
      });
    }),
    on("site:permission", (ask) => {
      if (!appById(ask.tabId)) return;
      setAsks((all) => [...all.filter((a) => a.requestId !== ask.requestId), ask]);
      if (openId() !== ask.tabId) mark(ask.tabId, true);
    }),
    on("site:permission_closed", ({ requestId }) => dropAsk(requestId)),
  ];
  const unbind = bindShortcuts({
    appRail: () => {
      if (!workspace()) return false;
      setShown(!apps().shown);
    },
    appNumber: (n) => !!workspace() && nthApp(n),
  });
  onCleanup(() => {
    unbind();
    for (const stop of stops) void stop.then((off) => off());
  });
}

/** For tests: nothing open, nothing heard. */
export function resetApps(): void {
  setPanel(null);
  setLive(reconcile({}));
  setAsks([]);
  setWaiting(new Set<string>());
  openTab = () => {};
  sync = Promise.resolve();
}
