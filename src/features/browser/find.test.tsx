// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TabRuntime } from "../../lib/contracts";

const core = vi.hoisted(() => ({
  calls: [] as [string, unknown][],
  heard: {} as Record<string, (payload: unknown) => void>,
}));
vi.mock("../../lib/ipc", () => ({
  AppError: class extends Error {},
  call: async (command: string, args: unknown) => {
    core.calls.push([command, args]);
    return null;
  },
  on: async (event: string, take: (payload: unknown) => void) => {
    core.heard[event] = take;
    return () => {};
  },
}));

const { setRuntime, setSettings } = await import("../../lib/app-state");
const { SETTINGS } = await import("../../lib/settings");
const { attachFind, closeFind, findStep, openFind, pageMoved } = await import("./find");
const { setCovered } = await import("./on-screen");
const { FindBar } = await import("./FindBar");
const { zoomed, zoomPage } = await import("./zoom");

const page = (over: Partial<TabRuntime> = {}) =>
  ({
    id: "t",
    url: "https://a.example/x",
    loading: false,
    zoom: 1,
    error: null,
    ...over,
  }) as TabRuntime;
const sent = (command: string) => core.calls.filter(([c]) => c === command).map(([, args]) => args);
const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Find in page" });
/** What the core says of the page, as `attachBrowserEvents` takes it in. */
const moves = (over: Partial<TabRuntime>) => {
  const now = page(over);
  pageMoved(now);
  setRuntime("t", now);
};
const found = (count: number, at: number) =>
  core.heard["browser:find"]?.({ tabId: "t", count, at });

describe("finding on a page", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    core.calls = [];
    setRuntime("t", page());
    await attachFind();
  });
  afterEach(() => {
    closeFind("t");
    cleanup();
    vi.useRealTimers();
  });
  const type = (text: string) => {
    fireEvent.input(field(), { target: { value: text } });
    vi.advanceTimersByTime(200);
  };

  it("is only offered where a page can be seen", () => {
    expect(openFind("t")).toBe(false);
    render(() => <FindBar tabId="t" />);
    expect(openFind("another")).toBe(true);
    expect(document.activeElement).toBe(field());
  });

  it("says how far it has come and goes both ways", () => {
    render(() => <FindBar tabId="t" />);
    openFind("t");
    type("tide");
    expect(sent("browser_find").at(-1)).toEqual({ id: "t", text: "tide", matchCase: false });
    found(17, 3);
    expect(screen.getByRole("status").textContent).toBe("3 of 17");
    fireEvent.keyDown(field(), { key: "Enter" });
    fireEvent.keyDown(field(), { key: "Enter", shiftKey: true });
    findStep("t", false);
    expect(sent("browser_find_next").map((a) => (a as { back: boolean }).back)).toEqual([
      false,
      true,
      false,
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Match case" }));
    vi.advanceTimersByTime(200);
    expect(sent("browser_find").at(-1)).toEqual({ id: "t", text: "tide", matchCase: true });
    // Before the page answers (count is still null), Enter tries the search again.
    const whileWaiting = sent("browser_find").length;
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(sent("browser_find")).toHaveLength(whileWaiting + 1);
    found(0, 0);
    expect(screen.getByRole("status").textContent).toBe("No matches");
    const before = sent("browser_find").length;
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(sent("browser_find")).toHaveLength(before + 1);
  });

  it("gives the page the keyboard back when it closes, and offers the same words again", () => {
    render(() => <FindBar tabId="t" />);
    openFind("t");
    type("tide");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(sent("browser_find_end")).toHaveLength(1);
    expect(sent("browser_focus")).toEqual([{ id: "t" }]);
    openFind("t");
    expect(field().value).toBe("tide");
  });

  it("searches a reloaded page again, and ends on another one", () => {
    render(() => <FindBar tabId="t" />);
    openFind("t");
    type("tide");
    const before = sent("browser_find").length;
    moves({ loading: true });
    moves({ loading: false, url: "https://a.example/x#part" });
    expect(sent("browser_find")).toHaveLength(before + 1);
    moves({ loading: true, url: "https://a.example/other" });
    moves({ loading: false, url: "https://a.example/other" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(sent("browser_focus")).toEqual([]);
  });

  it("follows a page that loads while another tab is looked at", () => {
    const { unmount } = render(() => <FindBar tabId="t" />);
    openFind("t");
    type("tide");
    unmount();
    moves({ loading: true });
    moves({ loading: false, url: "https://a.example/other" });
    render(() => <FindBar tabId="t" />);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("looks for nothing behind an app that fills the window", () => {
    render(() => <FindBar tabId="t" />);
    setCovered(true);
    expect(openFind("t")).toBe(false);
    setCovered(false);
    expect(openFind("t")).toBe(true);
  });

  it("zooms the page in sight, and names a size only when it is not the usual one", () => {
    expect(zoomPage("in", "t")).toBe(false);
    render(() => <FindBar tabId="t" />);
    expect(zoomPage("in", "t")).toBe(true);
    expect(sent("browser_zoom")).toEqual([{ id: "t", step: "in" }]);
    expect(zoomed("t")).toBeUndefined();
    setRuntime("t", "zoom", 1.25);
    expect(zoomed("t")).toBe("125%");
    setSettings({ ...SETTINGS, pages: { zoom: 125 } });
    expect(zoomed("t")).toBeUndefined();
    setSettings(null);
  });
});
