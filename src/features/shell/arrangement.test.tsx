// @vitest-environment jsdom
/** The window arranged the person's way: what moves, what goes and what is saved. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  overlays,
  setSession,
  setSettings,
  setTabGroups,
  setTabs,
  settings,
  setWorkspace,
  setWorkspaces,
} from "../../lib/app-state";
import type { Tab, TabGroup, Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { FRAME, type Frame } from "../../lib/prefs/frame";
import { defaultSession } from "../../lib/session";
import { SETTINGS } from "../../lib/settings";
import { dismissToast, MenuHost, ToastHost } from "../../ui";
import { showWorkspace } from "../conversation/state";
import { closeSettings, settingsPlace } from "../settings/state";
import { LayoutSettings } from "./LayoutSettings";
import { Shell } from "./Shell";
import type { ShellActions, ShellPanes } from "./types";

vi.mock("../../lib/ipc", () => {
  class AppError extends Error {}
  return { AppError, call: vi.fn(), on: vi.fn(async () => () => {}) };
});

const calls: { command: string; args: Record<string, unknown> }[] = [];
const Nothing = () => <div />;
const panes = new Proxy({} as ShellPanes, { get: () => Nothing });
const actions = new Proxy({} as ShellActions, { get: () => async () => {} });
const project: Workspace = {
  ...{ id: "w1", name: "w1", path: "/p/w1", trusted: true, createdAt: 1, lastOpenedAt: 1 },
};
const tab = (id: string, position: number) =>
  ({
    ...{ id, workspaceId: "w1", url: `https://${id}.example/`, title: id },
    ...{ position, pinned: false, lastActiveAt: position, scrollY: 0 },
  }) as Tab;

function arrange(frame: Partial<Frame>) {
  setSettings({ ...SETTINGS, frame: { ...FRAME, ...frame } });
}

async function open(frame: Partial<Frame>, split = false) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  arrange(frame);
  setWorkspace(project);
  setWorkspaces([project]);
  setTabs(reconcile([tab("first", 0), tab("second", 1)]));
  setSession(
    reconcile({
      ...defaultSession(),
      activeTabId: "first",
      splitTabId: split ? "second" : null,
    }),
  );
  const made = render(() => (
    <>
      <Shell panes={panes} actions={actions} onSettings={() => {}} />
      <MenuHost />
      <ToastHost />
    </>
  ));
  await showWorkspace();
  return made;
}

const rail = () => document.getElementById("nagi-rail");
const strip = () => document.querySelector<HTMLElement>('[data-region="tabs"]');
const button = (name: string) => screen.queryByRole("button", { name });
const toggleRail = () =>
  fireEvent.keyDown(document.body, { key: "b", code: "KeyB", ctrlKey: true });

beforeEach(() => {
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
  closeSettings();
  setSettings(null);
  vi.unstubAllGlobals();
});

describe("tabs along the top", () => {
  it("leave the sidebar and stand under the bar", async () => {
    await open({ tabs: "top" });
    const along = within(strip() as HTMLElement);
    expect(along.getByRole("list", { name: "Tabs" })).toBeTruthy();
    expect(along.getByRole("button", { name: "New tab" })).toBeTruthy();
    expect(within(rail() as HTMLElement).queryByRole("list", { name: "Tabs" })).toBeNull();
  });

  it("move the window by their empty part, and only by that", async () => {
    await open({ tabs: "top" });
    const along = strip() as HTMLElement;
    const drags = () => calls.filter((c) => c.command === "frame_drag").length;
    const press = (on: Element, to: number) => {
      fireEvent.pointerDown(on, { button: 0, buttons: 1, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(on, { buttons: 1, clientX: to, clientY: 10 });
      fireEvent.pointerMove(on, { buttons: 1, clientX: to + 9, clientY: 10 });
      fireEvent.pointerUp(on, { button: 0 });
    };
    press(within(along).getByRole("button", { name: "New tab" }), 40);
    expect(drags()).toBe(0);
    press(along, 40);
    expect(drags()).toBe(1);
    fireEvent.doubleClick(along);
    expect(calls.find((c) => c.command === "frame_action")?.args.action).toBe("maximize");
  });

  it("move with Ctrl+Shift and an arrow", async () => {
    await open({ tabs: "top" });
    const first = strip()?.querySelector('[data-tab="first"]') as HTMLElement;
    fireEvent.keyDown(first, { key: "ArrowRight", ctrlKey: true, shiftKey: true });
    await waitFor(() =>
      expect(calls.find((c) => c.command === "tab_reorder")?.args.ids).toEqual(["second", "first"]),
    );
  });
});

describe("a compact sidebar", () => {
  it("is away until Ctrl+B, and Escape puts it back", async () => {
    await open({ compact: true });
    expect(rail()).toBeNull();
    toggleRail();
    await waitFor(() => expect(rail()?.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(rail()).toBeNull();
  });

  it("goes when something outside it is pressed", async () => {
    await open({ compact: true });
    toggleRail();
    await waitFor(() => expect(rail()).not.toBeNull());
    fireEvent.pointerDown(document.body);
    expect(rail()).toBeNull();
  });

  const holes = () =>
    calls.filter((c) => c.command === "frame_hole" && c.args.of === "sidebar").map((c) => c.args);

  it("lies in an opening of the pages, which are not put away for it", async () => {
    await open({ compact: true });
    toggleRail();
    await waitFor(() => expect(rail()).not.toBeNull());
    expect(overlays()).toBe(0);
    await waitFor(() => expect(holes().length).toBeGreaterThan(0));
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(holes().at(-1)?.hole).toBeNull());
  });

  it("comes out where the rail of apps stands at its edge, but not for an app", async () => {
    await open({ compact: true, tabs: "right", sidebar: "right", apps: "right" });
    const apps = document.querySelector(".ap-rail") as HTMLElement;
    // Nothing has a size here, so the last pixels before the end are everywhere but far away.
    const inside = { clientX: -100, bubbles: true };
    fireEvent.pointerMove(within(apps).getAllByRole("button")[0] as HTMLElement, inside);
    await new Promise((done) => setTimeout(done, 250));
    expect(rail()).toBeNull();
    fireEvent.pointerMove(apps, inside);
    await waitFor(() => expect(rail()).not.toBeNull());
    fireEvent.pointerMove(document.body, inside);
    await waitFor(() => expect(rail()).toBeNull());
  });

  it("stays away for the rail of apps on the other side", async () => {
    await open({ compact: true, apps: "right" });
    fireEvent.pointerMove(document.querySelector(".ap-rail") as HTMLElement, { bubbles: true });
    await new Promise((done) => setTimeout(done, 250));
    expect(rail()).toBeNull();
  });
});

it("takes the chosen buttons off the toolbar", async () => {
  await open({ toolbar: ["ask"] });
  expect(button("Notebook")).toBeNull();
  expect(button("Split view")).toBeNull();
  expect(button("Bookmark this page")).toBeNull();
  expect(button("Ask Nagi")).toBeTruthy();
});

it("has the password manager one press away, unless it is taken off", async () => {
  await open({});
  expect(button("1Password")).toBeNull();
  const privacy = { ...SETTINGS.privacy, passwords: "onepassword" as const };
  setSettings({ ...SETTINGS, privacy });
  fireEvent.click(button("1Password") as HTMLElement);
  expect(button("1Password")?.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(button("1Password") as HTMLElement);
  await waitFor(() => expect(button("1Password")?.getAttribute("aria-expanded")).toBe("false"));
  setSettings({ ...SETTINGS, privacy, frame: { ...FRAME, manager: false } });
  expect(button("1Password")).toBeNull();
});

it("moves the sidebar's button to its side of the bar", async () => {
  await open({ tabs: "right", sidebar: "right" });
  expect(document.querySelector(".sh")?.getAttribute("data-sidebar")).toBe("right");
  const end = document.querySelector("[data-end]") as HTMLElement;
  expect(within(end).getByRole("button", { name: "Hide sidebar" })).toBeTruthy();
});

it("splits one page above the other when asked", async () => {
  await open({ split: "rows" }, true);
  expect(
    screen.getByRole("separator", { name: "Split position" }).getAttribute("aria-orientation"),
  ).toBe("horizontal");
});

it("saves a choice as soon as it is made", async () => {
  arrange({});
  render(() => <LayoutSettings />);
  fireEvent.click(screen.getByRole("switch", { name: "Hide sidebar automatically" }));
  fireEvent.click(screen.getByRole("switch", { name: "Notebook button" }));
  expect(settings()?.frame).toMatchObject({
    compact: true,
    toolbar: ["bookmark", "split", "ask"],
  });
  await waitFor(() =>
    expect(calls.filter((c) => c.command === "settings_save").length).toBeGreaterThan(0),
  );
});

describe("Ask Nagi and the notebook", () => {
  const panel = (name: string) =>
    document.querySelector<HTMLElement>(`.sh-right[data-panel="${name}"]`) as HTMLElement;
  const press = (name: string) => fireEvent.click(button(name) as HTMLElement);

  it("are open together on different sides", async () => {
    await open({ notebook: "left" });
    press("Ask Nagi");
    press("Notebook");
    expect(panel("agent").hidden).toBe(false);
    expect(panel("notebook").hidden).toBe(false);
    expect(panel("agent").dataset.side).toBe("right");
    expect(panel("notebook").dataset.side).toBe("left");
    press("Close Ask Nagi");
    expect(panel("agent").hidden).toBe(true);
    expect(panel("notebook").hidden).toBe(false);
  });

  it("take each other's place on the same side", async () => {
    await open({});
    press("Ask Nagi");
    press("Notebook");
    expect(panel("agent").hidden).toBe(true);
    expect(panel("notebook").hidden).toBe(false);
  });

  it("change sides without being made again", async () => {
    await open({});
    press("Ask Nagi");
    const before = panel("agent");
    const page = document.querySelector(".sh-half");
    arrange({ ask: "left" });
    expect(panel("agent")).toBe(before);
    expect(before.dataset.side).toBe("left");
    expect(document.querySelector(".sh-half")).toBe(page);
  });
});

describe("the layout menu", () => {
  const menu = () => screen.queryByRole("menu", { name: "Layout" });
  const item = (name: string) => {
    const rows = within(menu() as HTMLElement);
    return (rows.queryByRole("menuitem", { name }) ??
      rows.getByRole("menuitemradio", { name })) as HTMLElement;
  };

  it("opens on an empty part of the sidebar with the present choice checked", async () => {
    await open({});
    fireEvent.contextMenu(rail() as HTMLElement);
    expect(item("Move tabs to the left").getAttribute("aria-checked")).toBe("true");
    expect(item("Move tabs to the top").getAttribute("aria-checked")).toBe("false");
    expect(item("App rail on the right").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(item("Move tabs to the top"));
    expect(settings()?.frame.tabs).toBe("top");
    expect(strip()).not.toBeNull();
  });

  it("opens on the strip along the top and on the sidebar's button", async () => {
    await open({ tabs: "top" });
    fireEvent.contextMenu(strip() as HTMLElement);
    expect(menu()).not.toBeNull();
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    fireEvent.contextMenu(button("Hide sidebar") as HTMLElement);
    expect(menu()).not.toBeNull();
  });

  it("leaves a tab its own menu", async () => {
    await open({});
    fireEvent.contextMenu(rail()?.querySelector('[data-tab="first"]') as HTMLElement);
    expect(menu()).toBeNull();
    expect(screen.getByRole("menu", { name: "first" })).toBeTruthy();
  });

  it("opens Settings at Layout", async () => {
    await open({});
    fireEvent.contextMenu(rail() as HTMLElement);
    fireEvent.click(item("Customize layout…"));
    expect(settingsPlace()?.category).toBe("layout");
  });

  it("resets the arrangement, and Undo brings it back", async () => {
    await open({ tabs: "right", compactTabs: true, ask: "left" });
    fireEvent.contextMenu(rail() as HTMLElement);
    fireEvent.click(item("Reset layout"));
    expect(settings()?.frame).toEqual(FRAME);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(settings()?.frame).toMatchObject({ tabs: "right", compactTabs: true, ask: "left" });
  });
});

describe("tab groups", () => {
  const group = { id: "g", workspaceId: "w", name: "Tides", color: "green", collapsed: false };
  const name = () => screen.getByRole("button", { name: "Tab group Tides" });
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-tab="${id}"]`);
  const grouped = async () => {
    const made = await open({});
    setTabGroups(reconcile([group as TabGroup]));
    setTabs((t) => t.id === "second", { groupId: "g" });
    return made;
  };
  afterEach(() => setTabGroups(reconcile([])));

  it("fold away with a press, and open for a tab that is chosen", async () => {
    await grouped();
    expect(name().getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(name());
    await waitFor(() => expect(row("second")).toBeNull());
    expect(calls.find((c) => c.command === "tab_group_save")?.args).toEqual({
      ...{ id: "g", name: "Tides", color: "green", collapsed: true },
    });
    setSession("activeTabId", "second");
    await waitFor(() => expect(row("second")).toBeTruthy());
  });

  it("take a tab in with Alt and an arrow, and let it go again", async () => {
    await grouped();
    fireEvent.keyDown(row("first") as HTMLElement, { key: "ArrowDown", altKey: true });
    await waitFor(() =>
      expect(calls.find((c) => c.command === "tab_reorder")?.args).toMatchObject({
        ...{ ids: ["first", "second"], groups: ["g", "g"] },
      }),
    );
    expect(await screen.findByText(/in the group Tides/)).toBeTruthy();
    calls.length = 0;
    fireEvent.contextMenu(row("first") as HTMLElement);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove from group" }));
    await waitFor(() =>
      expect(calls.find((c) => c.command === "tab_reorder")?.args.groups).toEqual(["g", null]),
    );
  });

  it("begin from the menu of a tab, and ask for a name", async () => {
    await open({});
    vi.mocked(call).mockImplementation((async (command: string, args: Record<string, unknown>) => {
      calls.push({ command, args });
      return command === "tab_group_create" ? { ...group, id: "new", name: "" } : null;
    }) as typeof call);
    fireEvent.contextMenu(row("first") as HTMLElement);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Add to new group" }));
    const field = await screen.findByRole("textbox", { name: "Name of the tab group" });
    fireEvent.input(field, { target: { value: "Harbour" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await screen.findByRole("button", { name: "Tab group Harbour" });
    expect(calls.find((c) => c.command === "tab_reorder")?.args.groups).toEqual(["new", null]);
  });
});

describe("the sound of a tab", () => {
  it("is set from its menu, which stays open", async () => {
    await open({});
    setTabs((t) => t.id === "first", { url: "https://a.example/" });
    fireEvent.contextMenu(document.querySelector('[data-tab="first"]') as HTMLElement);
    const slider = await screen.findByRole("slider", { name: "Volume" });
    fireEvent.input(slider, { target: { value: "40" } });
    fireEvent.input(slider, { target: { value: "35" } });
    await waitFor(() =>
      expect(calls.filter((c) => c.command === "tab_set_sound").map((c) => c.args)).toEqual([
        { id: "first", volume: 35, muted: false },
      ]),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Mute tab" }));
    await waitFor(() => expect(screen.getByRole("img", { name: "Muted" })).toBeTruthy());
  });

  it("never has two changes on their way, and ends with the last", async () => {
    await open({});
    setTabs((t) => t.id === "first", { url: "https://a.example/" });
    const sent: { volume: number; done: () => void }[] = [];
    vi.mocked(call).mockImplementation((async (command: string, args: { volume: number }) => {
      if (command !== "tab_set_sound") return undefined;
      await new Promise<void>((done) => sent.push({ volume: args.volume, done }));
      return true;
    }) as never);
    fireEvent.contextMenu(document.querySelector('[data-tab="first"]') as HTMLElement);
    const slider = await screen.findByRole("slider", { name: "Volume" });
    fireEvent.input(slider, { target: { value: "60" } });
    await waitFor(() => expect(sent.length).toBe(1));
    fireEvent.input(slider, { target: { value: "40" } });
    fireEvent.input(slider, { target: { value: "30" } });
    await new Promise((done) => setTimeout(done, 200));
    expect(sent.length).toBe(1);
    sent[0]?.done();
    await waitFor(() => expect(sent.map((s) => s.volume)).toEqual([60, 30]));
    sent[1]?.done();
  });

  it("says when a page has to be loaded again for it", async () => {
    await open({});
    setTabs((t) => t.id === "first", { url: "https://b.example/" });
    vi.mocked(call).mockImplementation((async () => false) as unknown as typeof call);
    fireEvent.contextMenu(document.querySelector('[data-tab="first"]') as HTMLElement);
    fireEvent.input(await screen.findByRole("slider", { name: "Volume" }), {
      target: { value: "40" },
    });
    await screen.findByRole("button", { name: "Reload page" });
  });
});

describe("the space switch when the sidebar is away", () => {
  it("stays visible at the foot of the window", async () => {
    await open({});
    expect(document.querySelector(".sh-foot")).toBeNull();
    setSession("panels", "browse", "railOpen", false);
    await waitFor(() => expect(rail()).toBeNull());
    const foot = document.querySelector<HTMLElement>(".sh-foot");
    expect(foot).toBeTruthy();
    expect(within(foot as HTMLElement).getByRole("radiogroup", { name: "Layout" })).toBeTruthy();
  });
});
