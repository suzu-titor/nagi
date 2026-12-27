// @vitest-environment jsdom
/** The window itself, up to what the core is asked and with what it answers. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setOverlays } from "../../lib/app-state";
import type { Commands, Events } from "../../lib/contracts";
import { fillWindow, layOut } from "../shell/fake-core";

type Asked = { command: string; args: Record<string, unknown> | undefined };
const asked: Asked[] = [];
const hearing = new Map<string, (payload: never) => void>();
let first: string[] = [];
const answers: Partial<Record<keyof Commands, (args: never) => unknown>> = {
  settings_load: () => ({}),
  incognito_start: () => ({ window: "win-3", open: first }),
  workspace_list: () => [{ id: "harbour" }],
  bookmark_list: ({ workspaceId }: { workspaceId: string | null }) =>
    workspaceId ? [{ id: "b", url: "https://tides.example.com/", title: "Tides", folder: [] }] : [],
};
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<object>()),
  call: async (command: keyof Commands, args: never) => {
    asked.push({ command, args });
    return answers[command]?.(args) ?? null;
  },
  on: async (event: string, handler: (payload: never) => void) => {
    hearing.set(event, handler);
    return () => hearing.delete(event);
  },
}));
const say = <K extends keyof Events>(event: K, payload: Events[K]) =>
  hearing.get(event)?.(payload as never);

const { Incognito } = await import("./Incognito");
beforeEach(() => {
  asked.length = 0;
  first = [];
  fillWindow(1200);
  layOut(() => 0);
  Element.prototype.getAnimations = () => [];
  window.matchMedia = (() => ({ matches: false })) as never;
});
afterEach(() => {
  setOverlays(0);
  cleanup();
});

const pageAsks = (kind: string) =>
  asked
    .filter((a) => a.command === "incognito_page")
    .map((a) => a.args as { id: string; action: { kind: string; url?: string } })
    .filter((a) => a.action.kind === kind);
const tabs = () =>
  within(screen.getByRole("list", { name: "Tabs" }))
    .queryAllByRole("listitem")
    .map((row) => row.querySelector(".sb-label")?.textContent);
const address = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Address" });
const go = (text: string) => {
  fireEvent.focus(address());
  address().value = text;
  fireEvent.keyDown(address(), { key: "Enter" });
};
const start = async () => {
  render(() => <Incognito />);
  await waitFor(() => expect(tabs()).not.toHaveLength(0));
};

it("says what is kept, and starts no page until there is one to open", async () => {
  await start();
  expect(tabs()).toEqual(["New tab"]);
  expect(screen.getByRole("heading").textContent).toBe("This window forgets");
  expect(screen.getByRole("button", { name: /^No assistant here/ })).toBeTruthy();
  expect(asked.some((a) => a.command === "incognito_page")).toBe(false);
  go("tides.example.com/today");
  await waitFor(() => expect(pageAsks("show")).not.toHaveLength(0));
  expect(pageAsks("navigate")).toEqual([
    { id: "private-win-3-1", action: { kind: "navigate", url: "https://tides.example.com/today" } },
  ]);
});

it("asks for nothing that writes a tab, a session or a visit down", async () => {
  first = ["https://tides.example.com/", "https://sill.example.com/"];
  await start();
  say("incognito:page", { id: "private-win-3-1", change: { title: "Tides", loading: false } });
  fireEvent.click(screen.getByRole("button", { name: "Tides" }));
  fireEvent.click(screen.getByRole("button", { name: "Close Tides" }));
  await waitFor(() => expect(pageAsks("close")).toHaveLength(1));
  const allowed =
    /^(incognito_(start|page)|settings_load|workspace_list|bookmark_list|app_ready|frame_\w+|browser_focus_ui)$/;
  expect(asked.map((a) => a.command).filter((name) => !allowed.test(name))).toEqual([]);
});

it("opens in tabs beside it what a page or another window opens", async () => {
  first = ["https://tides.example.com/"];
  await start();
  say("incognito:page", { id: "private-win-3-1", change: { popup: "https://a.example.com/" } });
  say("incognito:open", "https://b.example.com/");
  say("incognito:page", { id: "private-win-9-1", change: { popup: "https://no.example.com/" } });
  expect(tabs()).toEqual(["tides.example.com", "a.example.com", "b.example.com"]);
  // One that nobody clicked for waits for a yes.
  say("incognito:page", { id: "private-win-3-1", change: { held: "https://c.example.com/" } });
  expect(tabs()).toHaveLength(3);
  fireEvent.click(await screen.findByRole("button", { name: "Open it" }));
  expect(tabs()).toHaveLength(4);
});

it("closes and reopens tabs with the keys, and goes with its last tab", async () => {
  first = ["https://a.example.com/", "https://b.example.com/"];
  await start();
  say("incognito:page", { id: "private-win-3-2", change: { combo: "ctrl+w" } });
  await waitFor(() => expect(tabs()).toEqual(["a.example.com"]));
  fireEvent.keyDown(window, { key: "T", code: "KeyT", ctrlKey: true, shiftKey: true });
  expect(tabs()).toEqual(["a.example.com", "b.example.com"]);
  say("incognito:page", { id: "private-win-3-1", change: { close: true } });
  say("incognito:page", { id: "private-win-3-3", change: { close: true } });
  await waitFor(() =>
    expect(asked).toContainEqual({ command: "frame_action", args: { action: "close" } }),
  );
});

it("says why a page did not load, and tries again", async () => {
  first = ["https://a.example.com/"];
  await start();
  const error = { code: "dns", message: "" };
  say("incognito:page", { id: "private-win-3-1", change: { loading: false, error } });
  expect(await screen.findByText("Can't find a.example.com")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(pageAsks("navigate")).toHaveLength(2));
});

it("knows the bookmarks of every project, and makes one when asked", async () => {
  first = ["https://tides.example.com/"];
  await start();
  expect(await screen.findByRole("button", { name: "Remove bookmark" })).toBeTruthy();
  say("incognito:page", { id: "private-win-3-1", change: { url: "https://new.example.com/" } });
  fireEvent.click(await screen.findByRole("button", { name: "Bookmark this page" }));
  await waitFor(() =>
    expect(asked.find((a) => a.command === "bookmark_add")?.args).toEqual({
      workspaceId: null,
      url: "https://new.example.com/",
      title: "new.example.com",
    }),
  );
});
