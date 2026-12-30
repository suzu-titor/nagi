// @vitest-environment jsdom
/** Pinning a tab makes it a tile at the top of the sidebar, and unpinning brings it back. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  setRuntime,
  setSession,
  setSettings,
  setTabs,
  settings,
  setWorkspace,
  setWorkspaces,
  tabs,
} from "../../lib/app-state";
import type { Shortcut, Tab, Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { FRAME, type Frame } from "../../lib/prefs/frame";
import { defaultSession } from "../../lib/session";
import { SETTINGS } from "../../lib/settings";
import { dismissToast, MenuHost, ToastHost } from "../../ui";
import { showWorkspace } from "../conversation/state";
import { Shell } from "./Shell";
import type { ShellActions, ShellPanes } from "./types";

let windowOnly = false;
vi.mock("../../lib/windows", async (original) => {
  const actual = await original<typeof import("../../lib/windows")>();
  return { ...actual, tabsOnly: () => windowOnly };
});

vi.mock("../../lib/ipc", () => {
  class AppError extends Error {}
  return { AppError, call: vi.fn(), on: vi.fn(async () => () => {}) };
});

const calls: { command: string; args: Record<string, unknown> }[] = [];
const Nothing = () => <div />;
const panes = new Proxy({} as ShellPanes, { get: () => Nothing });
const project: Workspace = {
  ...{ id: "w1", name: "w1", path: "/p/w1", trusted: true, createdAt: 1, lastOpenedAt: 1 },
};
const makeTab = (id: string, url: string, position: number, pinned = false): Tab => ({
  ...{
    id,
    workspaceId: "w1",
    url,
    title: id,
    position,
    pinned,
    lastActiveAt: position,
    scrollY: 0,
  },
});

function createActions(): ShellActions {
  const own: Partial<ShellActions> = {
    selectTab: async (id) => {
      setSession("activeTabId", id);
    },
    newTab: async (url = "nagi:newtab") => {
      const made = makeTab(`new-${tabs.length}`, url, tabs.length);
      setTabs(reconcile([...tabs, made]));
      setSession("activeTabId", made.id);
      return made;
    },
    closeTab: async (id) => {
      setTabs(reconcile(tabs.filter((t) => t.id !== id)));
    },
    setTabPinned: async (id, pinned) => {
      await call("tab_set_pinned", { id, pinned });
      setTabs((t) => t.id === id, pinned ? { pinned, groupId: null } : { pinned });
    },
  };
  return new Proxy(own as ShellActions, {
    get: (target, name) => target[name as keyof ShellActions] ?? (async () => {}),
  });
}

async function open(
  options: {
    tabs?: Tab[];
    active?: string | null;
    pinnedSites?: Shortcut[];
    frame?: Partial<Frame>;
  } = {},
) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  setSettings({
    ...SETTINGS,
    pinnedSites: options.pinnedSites ?? [],
    frame: { ...FRAME, ...options.frame },
  });
  setWorkspace(project);
  setWorkspaces([project]);
  const initial = options.tabs ?? [
    makeTab("alpha", "https://alpha.example/page", 0),
    makeTab("beta", "https://beta.example/", 1),
  ];
  setTabs(reconcile(initial));
  setRuntime(reconcile({}));
  setSession(
    reconcile({
      ...defaultSession(),
      activeTabId: options.active ?? initial[0]?.id ?? null,
    }),
  );
  const actions = createActions();
  render(() => (
    <>
      <Shell panes={panes} actions={actions} onSettings={() => {}} />
      <MenuHost />
      <ToastHost />
    </>
  ));
  await showWorkspace();
}

const rail = () => document.getElementById("nagi-rail") as HTMLElement;
const tabRow = (id: string, inRoot: HTMLElement = rail()) =>
  inRoot.querySelector<HTMLElement>(`[data-tab="${id}"]`);
const tiles = () =>
  screen.queryByRole("list", { name: "Pinned sites" })
    ? within(screen.getByRole("list", { name: "Pinned sites" })).getAllByRole("button")
    : [];

beforeEach(() => {
  windowOnly = false;
  calls.length = 0;
  vi.mocked(call).mockImplementation((async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    return command.endsWith("_list") ? [] : null;
  }) as typeof call);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  dismissToast();
  setSettings(null);
  setRuntime(reconcile({}));
  delete document.documentElement.dataset.motion;
  vi.unstubAllGlobals();
});

describe("pinning a tab as a tile", () => {
  it("shows one Pin tab item, moves the tab to a tile, and unpins with Undo", async () => {
    await open();
    fireEvent.contextMenu(tabRow("alpha") as HTMLElement);
    const menu = screen.getByRole("menu", { name: "alpha" });
    expect(within(menu).getByRole("menuitem", { name: "Pin tab" })).toBeTruthy();
    expect(within(menu).queryByRole("menuitem", { name: "Add site as a tile" })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Pin tab" }));

    await waitFor(() => expect(tiles()).toHaveLength(1));
    await waitFor(() => expect(tabRow("alpha")).toBeNull());
    expect(tabs.find((t) => t.id === "alpha")?.pinned).toBe(true);
    expect(settings()?.pinnedSites[0]?.url).toBe("https://alpha.example/");
    expect(tiles()[0]?.getAttribute("aria-current")).toBe("page");
    // The first remaining tab in the sidebar list stays keyboard-reachable.
    expect(tabRow("beta")?.tabIndex).toBe(0);

    // Tile menu offers Close tab while open and Unpin in place of Remove tile.
    fireEvent.contextMenu(tiles()[0] as HTMLElement);
    const tileMenu = screen.getByRole("menu", { name: "alpha.example" });
    expect(within(tileMenu).getByRole("menuitem", { name: "Edit" })).toBeTruthy();
    expect(within(tileMenu).getByRole("menuitem", { name: "Pin another site…" })).toBeTruthy();
    expect(within(tileMenu).getByRole("menuitem", { name: /^Close tab/ })).toBeTruthy();
    expect(within(tileMenu).queryByRole("menuitem", { name: "Remove tile" })).toBeNull();
    fireEvent.click(within(tileMenu).getByRole("menuitem", { name: "Unpin" }));

    await waitFor(() => expect(tiles()).toHaveLength(0));
    await waitFor(() => expect(tabRow("alpha")).toBeTruthy());
    expect(tabs.find((t) => t.id === "alpha")?.pinned).toBe(false);

    // Undo brings back both the tile and the tab's pinned state.
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(tiles()).toHaveLength(1));
    await waitFor(() => expect(tabRow("alpha")).toBeNull());
    expect(tabs.find((t) => t.id === "alpha")?.pinned).toBe(true);
  });

  it("opens the pinned tab, else pins an open tab, else opens a new pinned tab", async () => {
    const site: Shortcut = { id: "s1", url: "https://alpha.example/", title: "Alpha" };
    await open({
      pinnedSites: [site],
      tabs: [makeTab("beta", "https://beta.example/", 0)],
      active: "beta",
    });

    // No open tab: tile menu has no Close tab, and clicking opens a new pinned tab.
    fireEvent.contextMenu(tiles()[0] as HTMLElement);
    expect(screen.queryByRole("menuitem", { name: /^Close tab/ })).toBeNull();
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });

    fireEvent.click(tiles()[0] as HTMLElement);
    await waitFor(() => {
      const created = tabs.find((t) => t.url === "https://alpha.example/");
      expect(created?.pinned).toBe(true);
    });
    expect(tiles()[0]?.getAttribute("aria-current")).toBe("page");

    // Closing the tile's tab leaves the tile behind.
    fireEvent.contextMenu(tiles()[0] as HTMLElement);
    fireEvent.click(screen.getByRole("menuitem", { name: /^Close tab/ }));
    await waitFor(() => expect(tabs.some((t) => t.url === "https://alpha.example/")).toBe(false));
    expect(tiles()).toHaveLength(1);

    // Opening an unpinned tab of that site, then clicking the tile pins it.
    setTabs(reconcile([...tabs, makeTab("open-alpha", "https://alpha.example/doc", 2, false)]));
    expect(tabRow("open-alpha")).toBeTruthy();
    fireEvent.click(tiles()[0] as HTMLElement);
    await waitFor(() => expect(tabs.find((t) => t.id === "open-alpha")?.pinned).toBe(true));
    await waitFor(() => expect(tabRow("open-alpha")).toBeNull());
    expect(tiles()[0]?.getAttribute("aria-current")).toBe("page");
  });

  it("never hides non-websites, blocks pinning nagi:newtab, and hides the item in tabsOnly", async () => {
    await open({
      tabs: [
        makeTab("fresh", "nagi:newtab", 0, false),
        makeTab("old-pin", "nagi:newtab", 1, true),
        makeTab("web", "https://alpha.example/", 2, false),
      ],
      active: "fresh",
    });

    fireEvent.contextMenu(tabRow("fresh") as HTMLElement);
    const freshMenu = screen.getByRole("menu", { name: "New tab" });
    expect(within(freshMenu).queryByRole("menuitem", { name: /Pin tab|Unpin tab/ })).toBeNull();
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });

    fireEvent.contextMenu(tabRow("old-pin") as HTMLElement);
    const oldMenu = screen.getByRole("menu", { name: "New tab" });
    fireEvent.click(within(oldMenu).getByRole("menuitem", { name: "Unpin tab" }));
    await waitFor(() => expect(tabs.find((t) => t.id === "old-pin")?.pinned).toBe(false));

    cleanup();
    windowOnly = true;
    await open({
      tabs: [makeTab("web", "https://alpha.example/", 0, false)],
      active: "web",
    });
    const strip = document.querySelector<HTMLElement>('[data-region="tabs"]') as HTMLElement;
    fireEvent.contextMenu(tabRow("web", strip) as HTMLElement);
    expect(screen.queryByRole("menuitem", { name: /Pin tab|Unpin tab/ })).toBeNull();
  });

  it("keeps pinned tabs visible along the top while tiles stay in the sidebar", async () => {
    const site: Shortcut = { id: "s1", url: "https://alpha.example/", title: "Alpha" };
    await open({
      pinnedSites: [site],
      tabs: [
        makeTab("alpha", "https://alpha.example/", 0, true),
        makeTab("beta", "https://beta.example/", 1, false),
      ],
      active: "alpha",
      frame: { tabs: "top" },
    });
    const strip = document.querySelector<HTMLElement>('[data-region="tabs"]') as HTMLElement;
    expect(tabRow("alpha", strip)).toBeTruthy();
    expect(tabRow("alpha", strip)?.querySelector(".sb-pin")).toBeTruthy();
    expect(tiles()).toHaveLength(1);
    expect(tiles()[0]?.getAttribute("aria-current")).toBe("page");
  });

  it("returns a pinned tab to the sidebar list when it moves to another site", async () => {
    const site: Shortcut = { id: "s1", url: "https://alpha.example/", title: "Alpha" };
    await open({
      pinnedSites: [site],
      tabs: [
        makeTab("alpha", "https://alpha.example/", 0, true),
        makeTab("beta", "https://beta.example/", 1, false),
      ],
      active: "alpha",
    });
    expect(tabRow("alpha")).toBeNull();
    setRuntime("alpha", {
      ...{ id: "alpha", url: "https://elsewhere.example/", title: "Elsewhere", favicon: null },
      ...{ loading: false, canGoBack: false, canGoForward: false, live: true, audible: false },
      ...{ zoom: 1, error: null },
    });
    await waitFor(() => expect(tabRow("alpha")).toBeTruthy());
    expect(tiles()[0]?.getAttribute("aria-current")).toBeNull();
  });

  it("shows Unpin tab on an unpinned tab of a tiled site and restores on Undo", async () => {
    const site: Shortcut = { id: "s1", url: "https://alpha.example/", title: "Alpha" };
    await open({
      pinnedSites: [site],
      tabs: [
        makeTab("p1", "https://alpha.example/", 0, true),
        makeTab("u1", "https://alpha.example/sub", 1, false),
      ],
      active: "u1",
    });
    expect(tabRow("p1")).toBeNull();
    expect(tabRow("u1")).toBeTruthy();
    fireEvent.contextMenu(tabRow("u1") as HTMLElement);
    fireEvent.click(screen.getByRole("menuitem", { name: "Unpin tab" }));
    await waitFor(() => expect(tiles()).toHaveLength(0));
    await waitFor(() => expect(tabRow("p1")).toBeTruthy());
    expect(tabs.find((t) => t.id === "p1")?.pinned).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(tiles()).toHaveLength(1));
    await waitFor(() => expect(tabRow("p1")).toBeNull());
    expect(tabs.find((t) => t.id === "p1")?.pinned).toBe(true);
  });

  it("animates a newly pinned tile, and fades only under reduced motion", async () => {
    document.documentElement.style.setProperty("--t-tab", "200ms");
    document.documentElement.style.setProperty("--t-fade", "100ms");
    const animated: Keyframe[][] = [];
    const animate = function (this: Element, frames: Keyframe[] | PropertyIndexedKeyframes | null) {
      if (this.closest(".sb-tiles") && Array.isArray(frames)) animated.push(frames);
      return { finished: Promise.resolve(), cancel() {} } as unknown as Animation;
    };
    Element.prototype.animate = animate;
    Element.prototype.getAnimations = () => [];
    try {
      await open();
      fireEvent.contextMenu(tabRow("alpha") as HTMLElement);
      fireEvent.click(screen.getByRole("menuitem", { name: "Pin tab" }));
      await waitFor(() => expect(animated.length).toBeGreaterThan(0));
      expect(animated.at(-1)?.[0]).toMatchObject({ opacity: 0, scale: "0.94" });

      animated.length = 0;
      document.documentElement.dataset.motion = "less";
      fireEvent.contextMenu(tabRow("beta") as HTMLElement);
      fireEvent.click(screen.getByRole("menuitem", { name: "Pin tab" }));
      await waitFor(() => expect(animated.length).toBeGreaterThan(0));
      expect(animated.at(-1)?.[0]).toEqual({ opacity: 0 });
    } finally {
      Reflect.deleteProperty(Element.prototype, "animate");
      Reflect.deleteProperty(Element.prototype, "getAnimations");
    }
  });
});
