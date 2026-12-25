// @vitest-environment jsdom
/** The window arranged the person's way: what moves, what goes and what is saved. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  setSession,
  setSettings,
  setTabs,
  settings,
  setWorkspace,
  setWorkspaces,
} from "../../lib/app-state";
import type { Tab, Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { FRAME, type Frame } from "../../lib/prefs/frame";
import { defaultSession } from "../../lib/session";
import { SETTINGS } from "../../lib/settings";
import { MenuHost } from "../../ui";
import { showWorkspace } from "../conversation/state";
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
});

it("takes the chosen buttons off the toolbar", async () => {
  await open({ toolbar: ["ask"] });
  expect(button("Notebook")).toBeNull();
  expect(button("Split view")).toBeNull();
  expect(button("Bookmark this page")).toBeNull();
  expect(button("Ask Nagi")).toBeTruthy();
});

it("moves the sidebar's button to its side of the bar", async () => {
  await open({ sidebar: "right" });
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
  fireEvent.click(screen.getByRole("switch", { name: "Compact mode" }));
  fireEvent.click(screen.getByRole("switch", { name: "Notebook button" }));
  expect(settings()?.frame).toMatchObject({
    compact: true,
    toolbar: ["bookmark", "split", "ask"],
  });
  await waitFor(() =>
    expect(calls.filter((c) => c.command === "settings_save").length).toBeGreaterThan(0),
  );
});
