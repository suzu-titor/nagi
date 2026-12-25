// @vitest-environment jsdom
/** What a person does on the new tab page: change it, undo it, and write in it. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSettings, settings, setWorkspace } from "../../lib/app-state";
import type { Settings } from "../../lib/contracts";
import { flushAll } from "../../lib/flush";
import { SETTINGS } from "../../lib/settings";
import { ToastHost } from "../../ui";
import type { ShellController } from "../shell/controller";
import { NewTab } from "./NewTab";
import { NewTabSettings } from "./NewTabSettings";
import { searchFieldFor } from "./search-field";
import { tasks } from "./widgets/Tasks";

let saved: Settings[] = [];
let lists: Record<string, unknown> = {};
const shell = { navigate: vi.fn(), selectTab: vi.fn(), openFolder: vi.fn(), actions: {} };

beforeEach(() => {
  saved = [];
  lists = {};
  tasks.forget();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  window.matchMedia = (query: string) =>
    ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as never;
  mockIPC((command, args) => {
    const given = args as Record<string, unknown>;
    if (command === "settings_save") saved.push(given.settings as Settings);
    if (command === "newtab_locale") return { firstDay: 1, hour12: false };
    if (command === "newtab_list_read") return lists[given.kind as string] ?? null;
    if (command === "newtab_list_write") lists[given.kind as string] = given.value;
    return null;
  });
  setWorkspace({
    ...{ id: "w1", name: "Tides", path: null, trusted: true, createdAt: 1, lastOpenedAt: 1 },
  });
  setSettings(structuredClone(SETTINGS));
});

afterEach(() => {
  cleanup();
  clearMocks();
  vi.unstubAllGlobals();
});

const open = () => {
  render(() => (
    <>
      <NewTab shell={shell as unknown as ShellController} />
      <ToastHost />
    </>
  ));
};
const customize = () => fireEvent.click(screen.getByRole("button", { name: "Customize new tab" }));
const on = () => saved.at(-1)?.newTab.current.widgets ?? settings()?.newTab.current.widgets ?? [];
const widget = (kind: string) => on().find((w) => w.kind === kind);
const handle = (name: string) =>
  screen.getByRole("button", { name: new RegExp(`^${name}, column`) });

describe("the page as it is first seen", () => {
  it("shows the time, one place to type and the chosen sites", () => {
    open();
    expect(screen.getByRole("region", { name: "Clock" })).toBeTruthy();
    expect(
      screen.getByRole("combobox", { name: "Search the web or enter an address" }),
    ).toBeTruthy();
    expect(screen.getByRole("list", { name: "Favourite sites" })).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "Customize new tab" })).toBeNull();
  });
});

describe("going from one new tab to another", () => {
  it("gives each its own search field, known by its tab", async () => {
    const [tab, setTab] = createSignal("a");
    render(() => <NewTab shell={shell as unknown as ShellController} tabId={tab()} />);
    const field = () =>
      screen.getByRole<HTMLInputElement>("combobox", {
        name: "Search the web or enter an address",
      });
    await waitFor(() => expect(searchFieldFor("a")).toBe(field()));
    fireEvent.input(field(), { target: { value: "half a thought" } });
    setTab("b");
    await waitFor(() => expect(searchFieldFor("b")).toBe(field()));
    expect(searchFieldFor("a")).toBeUndefined();
    expect(field().value).toBe("");
  });
});

describe("changing the page with the keyboard", () => {
  it("moves and resizes a widget, saying where it went", async () => {
    open();
    customize();
    const before = widget("clock");
    fireEvent.keyDown(handle("Clock"), { key: "ArrowRight" });
    await waitFor(() => expect(widget("clock")?.x).toBe((before?.x ?? 0) + 1));
    expect(screen.getByText("Clock moved to column 4, row 2.")).toBeTruthy();
    fireEvent.keyDown(handle("Clock"), { key: "ArrowDown", shiftKey: true });
    await waitFor(() => expect(widget("clock")?.h).toBe(3));
    expect(screen.getByText("Clock is now 8 wide, 3 high.")).toBeTruthy();
    // Nothing overlaps: the search field gave way.
    expect(widget("search")?.y).toBeGreaterThanOrEqual(4);
  });

  it("removes a widget with Delete and brings it back with Undo", async () => {
    open();
    customize();
    fireEvent.keyDown(handle("Favourite sites"), { key: "Delete" });
    await waitFor(() => expect(widget("sites")).toBeUndefined());
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(widget("sites")).toBeDefined());
  });

  it("adds a widget from the tray and leaves with Escape, back to where it began", async () => {
    open();
    customize();
    fireEvent.click(screen.getByRole("button", { name: "Add Tasks" }));
    await waitFor(() => expect(widget("tasks")).toBeDefined());
    expect(await screen.findByText("Tasks added.")).toBeTruthy();
    fireEvent.keyDown(handle("Tasks"), { key: "Escape" });
    const button = await screen.findByRole("button", { name: "Customize new tab" });
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});

describe("keeping sight of what is being changed", () => {
  it("scrolls the chosen widget clear of the tray, and back to the top once done", async () => {
    open();
    const page = document.querySelector(".nt-scroll") as HTMLElement;
    const scrolled = vi.fn();
    page.scrollTo = scrolled as never;
    page.scrollTop = 300;
    customize();
    // The clock is above what can be seen, and the tray covers the lower half.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      const across = { left: 0, right: 600, width: 600, x: 0 };
      const [top, bottom] = this.matches(".nt-scroll")
        ? [40, 800]
        : this.matches(".nt-tray")
          ? [400, 790]
          : [-200, 0];
      return { ...across, top, bottom, y: top, height: bottom - top } as DOMRect;
    });
    fireEvent.click(screen.getByRole("button", { name: "Clock options" }));
    await waitFor(() => expect(scrolled).toHaveBeenCalled());
    // Its top comes to 16 below the top of the page: 300 + (-200 - 56).
    expect(scrolled.mock.lastCall?.[0]).toMatchObject({ top: 44 });
    vi.restoreAllMocks();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(scrolled.mock.lastCall?.[0]).toMatchObject({ top: 0 });
  });
});

describe("the backdrop and layouts", () => {
  it("keeps a gradient and a layout by name", async () => {
    open();
    customize();
    fireEvent.click(screen.getByRole("radio", { name: "Backdrop" }));
    fireEvent.click(screen.getByRole("radio", { name: "Gradient" }));
    await waitFor(() => expect(saved.at(-1)?.newTab.current.backdrop.kind).toBe("gradient"));
    fireEvent.click(screen.getByRole("radio", { name: "Layouts" }));
    fireEvent.input(screen.getByRole("textbox", { name: "Name for this layout" }), {
      target: { value: "Evening" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saved.at(-1)?.newTab.saved.map((l) => l.name)).toEqual(["Evening"]));
    expect(saved.at(-1)?.newTab.saved[0]?.backdrop.kind).toBe("gradient");
  });
});

describe("tasks on the page", () => {
  it("adds, finishes and keeps them", async () => {
    open();
    customize();
    fireEvent.click(screen.getByRole("button", { name: "Add Tasks" }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    const region = await screen.findByRole("region", { name: "Tasks" });
    const field = within(region).getByRole<HTMLInputElement>("textbox", { name: "Add a task" });
    await waitFor(() => expect(field.disabled).toBe(false));
    fireEvent.input(field, { target: { value: "Check the tide table" } });
    fireEvent.submit(field.closest("form") as HTMLFormElement);
    fireEvent.click(await within(region).findByRole("checkbox"));
    await flushAll();
    expect(JSON.stringify(lists.tasks)).toContain("Check the tide table");
    expect(JSON.stringify(lists.tasks)).toContain('"done":true');
  });
});

describe("the rows in Settings", () => {
  it("take the clock off the page and put it back", async () => {
    render(() => <NewTabSettings />);
    const clock = () => screen.getByRole<HTMLInputElement>("switch", { name: "Clock" });
    expect(clock().checked).toBe(true);
    fireEvent.click(clock());
    await waitFor(() => expect(widget("clock")).toBeUndefined());
    expect(screen.queryByRole("switch", { name: "Seconds" })).toBeNull();
    fireEvent.click(clock());
    await waitFor(() => expect(widget("clock")).toBeDefined());
  });
});
