// @vitest-environment jsdom
/** The application rail as a person meets it. */
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSettings, settings, setWorkspace } from "../../lib/app-state";
import type { AppState } from "../../lib/commands/apps";
import type { Settings, Workspace } from "../../lib/contracts";
import { call, on } from "../../lib/ipc";
import { normalizeApps } from "../../lib/prefs/apps";
import { FRAME } from "../../lib/prefs/frame";
import { dismissToast, MenuHost, ToastHost } from "../../ui";
import { AppDock } from "./AppDock";
import { AppsSettings } from "./AppsSettings";
import { apps, resetApps, useApps } from "./state";

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
  on: vi.fn(),
}));

let sent: [string, unknown][] = [];
let tabs: string[] = [];
const heard = new Map<string, (payload: unknown) => void>();
const tell = (event: string, payload: unknown) => heard.get(event)?.(payload);
const commands = (name: string) => sent.filter(([command]) => command === name).map(([, a]) => a);

const app = (id: string, title: string, extra = {}) => ({
  id,
  title,
  url: `https://${id}.example/`,
  ...extra,
});
const page = (id: string, extra: Partial<AppState> = {}): AppState => ({
  id,
  url: `https://${id}.example/`,
  title: "",
  favicon: null,
  live: true,
  asleep: false,
  loading: false,
  ready: true,
  canGoBack: false,
  canGoForward: false,
  audible: false,
  popped: false,
  error: null,
  ...extra,
});

beforeEach(() => {
  sent = [];
  tabs = [];
  heard.clear();
  vi.mocked(call).mockImplementation((async (command: string, args: unknown) => {
    sent.push([command, args]);
    return command === "apps_sync" ? [] : null;
  }) as typeof call);
  vi.mocked(on).mockImplementation((async (event: string, run: (payload: unknown) => void) => {
    heard.set(event, run);
    return () => {};
  }) as typeof on);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  setWorkspace({ id: "w" } as Workspace);
});
afterEach(() => {
  cleanup();
  dismissToast();
  dismissToast();
  resetApps();
  setSettings(null);
  setWorkspace(null);
  vi.unstubAllGlobals();
});

function start(saved: object = {}, side: "left" | "right" = "left") {
  setSettings({
    apps: normalizeApps({
      shown: true,
      items: [app("chat", "Chat"), app("music", "Music"), app("code", "Code")],
      ...saved,
    }),
  } as Settings);
  render(() => {
    useApps({ openTab: (url) => tabs.push(url) });
    return (
      <>
        <AppDock side={side} width={1536} filling={null} />
        <MenuHost />
        <ToastHost />
      </>
    );
  });
}

const mark = (name: RegExp | string) =>
  screen.getByRole("button", { name: typeof name === "string" ? new RegExp(`^${name}`) : name });
const marks = () =>
  [...document.querySelectorAll(".ap-app")].map((el) => el.getAttribute("aria-label"));
const panel = () => document.querySelector(".ap-panel");
const heading = () => panel()?.querySelector("h2")?.textContent;
const combo = (digit: number, extra: KeyboardEventInit = {}) =>
  fireEvent.keyDown(window, { code: `Digit${digit}`, ctrlKey: true, altKey: true, ...extra });

describe("opening and closing", () => {
  it("opens an app beside the rail and closes it again from the same mark", () => {
    start();
    fireEvent.click(mark("Chat"));
    expect(heading()).toBe("Chat");
    expect(mark("Chat").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(mark("Chat"));
    expect(panel()).toBeNull();
  });

  it("opens the app at a place with Ctrl+Alt and its number, and leaves AltGr typing alone", () => {
    start();
    combo(2);
    expect(heading()).toBe("Music");
    combo(2);
    expect(panel()).toBeNull();
    fireEvent.keyDown(window, {
      code: "Digit2",
      ctrlKey: true,
      altKey: true,
      modifierAltGraph: true,
    });
    expect(panel()).toBeNull();
  });

  it("hides the whole rail with Ctrl+Alt+0, says how to get it back, and Undo does", async () => {
    start();
    combo(0);
    await waitFor(() => expect(screen.queryByRole("navigation", { name: "Apps" })).toBeNull());
    expect(screen.getByText(/Ctrl\+Alt\+0 brings it back/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByRole("navigation", { name: "Apps" })).toBeTruthy());
  });

  it("closes with Escape and gives the keyboard back to the mark", () => {
    start();
    fireEvent.click(mark("Chat"));
    fireEvent.keyDown(panel() as Element, { key: "Escape" });
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(mark("Chat"));
  });

  it("leaves when the person goes back to the page, unless it stays open beside it", () => {
    start({ items: [app("chat", "Chat", { pinned: false }), app("music", "Music")] });
    fireEvent.click(mark("Chat"));
    tell("apps:page-focused", null);
    expect(panel()).toBeNull();
    fireEvent.click(mark("Music"));
    tell("apps:page-focused", null);
    expect(heading()).toBe("Music");
  });
});

describe("arranging the rail", () => {
  it("adds a service from the list, opens it, and marks it as on the rail", async () => {
    start({ items: [] });
    fireEvent.click(mark("Add an app"));
    fireEvent.click(mark("Telegram"));
    await waitFor(() => expect(heading()).toBe("Telegram"));
    expect(apps().items.map((a) => a.known)).toEqual(["telegram"]);
    expect(commands("apps_sync").at(-1)).toMatchObject({
      apps: [{ url: "https://web.telegram.org/" }],
    });
    fireEvent.click(mark("Add an app"));
    expect(screen.getByRole("button", { name: /Telegram.*On the rail/ })).toBeTruthy();
  });

  it("adds any web address, and says so when it is not one", async () => {
    start({ items: [] });
    fireEvent.click(mark("Add an app"));
    const field = screen.getByRole("textbox", { name: "Web address" });
    fireEvent.input(field, { target: { value: "file:///C:/x" } });
    fireEvent.submit(field.closest("form") as Element);
    expect(screen.getByRole("alert").textContent).toContain("Enter a web address");
    expect(apps().items).toHaveLength(0);
    fireEvent.input(field, { target: { value: "intranet.example.org" } });
    fireEvent.submit(field.closest("form") as Element);
    await waitFor(() => expect(marks()).toEqual(["intranet.example.org"]));
  });

  it("removes with Delete, and Undo puts the app back where it was", async () => {
    start();
    fireEvent.keyDown(mark("Music"), { key: "Delete" });
    await waitFor(() => expect(marks()).toEqual(["Chat", "Code"]));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(marks()).toEqual(["Chat", "Music", "Code"]));
  });

  it("moves along the rail with the arrows and reorders with Alt held, saying where to", async () => {
    start();
    mark("Chat").focus();
    fireEvent.keyDown(mark("Chat"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(mark("Music"));
    fireEvent.keyDown(mark("Music"), { key: "ArrowDown", altKey: true });
    await waitFor(() => expect(marks()).toEqual(["Chat", "Code", "Music"]));
    expect(screen.getByText("Music moved to position 3 of 3")).toBeTruthy();
    expect(document.activeElement).toBe(mark("Music"));
    expect(mark("Music").tabIndex).toBe(0);
    expect(mark("Chat").tabIndex).toBe(-1);
  });

  it("offers everything about an app in its menu", async () => {
    start();
    fireEvent.contextMenu(mark("Chat"));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Mute sound" }));
    await waitFor(() => expect(marks()[0]).toBe("Chat, muted"));
    fireEvent.contextMenu(mark("Chat"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open as a tab" }));
    expect(tabs).toEqual(["https://chat.example/"]);
  });

  it("comes out from the edge when it hides itself", () => {
    start({ autoHide: true });
    expect(screen.queryByRole("navigation", { name: "Apps" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show apps" }));
    expect(screen.getByRole("navigation", { name: "Apps" })).toBeTruthy();
    fireEvent.click(mark("Chat"));
    expect(screen.queryByRole("button", { name: "Show apps" })).toBeNull();
    expect(heading()).toBe("Chat");
  });
});

describe("what an app says", () => {
  it("marks an app whose title counts something, until it is opened", () => {
    start();
    tell("apps:state", page("chat", { title: "(3) Chat" }));
    expect(marks()[0]).toBe("Chat, something new");
    fireEvent.click(mark("Chat"));
    expect(marks()[0]).toBe("Chat");
  });

  it("shows a notification inside Nagi, and Open goes to the app and tells the page", () => {
    start();
    tell("apps:notification", { id: "music", title: "New release", body: "Listen now" });
    expect(screen.getByText("Music. New release: Listen now")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(heading()).toBe("Music");
    expect(commands("apps_notification_clicked")).toEqual([{ id: "music" }]);
  });

  it("opens a link from an app in a tab", () => {
    start();
    fireEvent.click(mark("Chat"));
    tell("apps:link", { id: "chat", url: "https://elsewhere.example/" });
    expect(tabs).toEqual(["https://elsewhere.example/"]);
  });

  it("asks in the panel before a site uses the microphone", () => {
    start();
    fireEvent.click(mark("Chat"));
    tell("site:permission", {
      requestId: "r1",
      tabId: "chat",
      origin: "https://chat.example",
      kind: "microphone",
      userInitiated: true,
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "chat.example wants to use your microphone.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));
    expect(commands("permission_respond")).toEqual([
      { requestId: "r1", allow: false, remember: false },
    ]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks one thing after the other when a call wants two", () => {
    start();
    fireEvent.click(mark("Chat"));
    const asks = (requestId: string, kind: string) =>
      tell("site:permission", {
        requestId,
        tabId: "chat",
        origin: "https://chat.example",
        kind,
        userInitiated: true,
      });
    asks("r1", "camera");
    asks("r2", "microphone");
    expect(screen.getByRole("alert").textContent).toContain("camera");
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    expect(screen.getByRole("alert").textContent).toContain("microphone");
    tell("site:permission_closed", { requestId: "r2" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(commands("permission_respond")).toEqual([
      { requestId: "r1", allow: true, remember: false },
    ]);
  });

  it("keeps the site's own icon for an address the person added", async () => {
    start();
    tell("apps:state", page("chat", { favicon: "data:image/png;base64,AAAA" }));
    await waitFor(() => expect(settings()?.apps.items[0]?.icon).toBe("data:image/png;base64,AAAA"));
  });

  it("closes the panel when the app moves to its own window", () => {
    start();
    fireEvent.click(mark("Chat"));
    tell("apps:state", page("chat", { popped: true }));
    expect(panel()).toBeNull();
    expect(marks()[0]).toBe("Chat, in its own window");
  });

  it("answers keys pressed while the app's page had the keyboard", () => {
    start();
    fireEvent.click(mark("Chat"));
    tell("apps:shortcut", { id: "chat", combo: "ctrl+r" });
    expect(commands("apps_reload")).toEqual([{ id: "chat" }]);
    tell("apps:shortcut", { id: "chat", combo: "ctrl+alt+3" });
    expect(heading()).toBe("Code");
    tell("apps:shortcut", { id: "code", combo: "ctrl+w" });
    expect(panel()).toBeNull();
  });
});

describe("in Settings", () => {
  it("changes and keeps what each app may do", async () => {
    setSettings({
      apps: normalizeApps({ shown: true, items: [app("chat", "Chat")] }),
      frame: { ...FRAME, apps: "left" },
    } as Settings);
    render(() => <AppsSettings />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Notifications" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Keep running" }));
    fireEvent.click(screen.getByRole("switch", { name: "Hide until the mouse is at the edge" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Side of the window" }), {
      target: { selectedIndex: 1 },
    });
    await waitFor(() =>
      expect(apps()).toMatchObject({
        autoHide: true,
        items: [{ notify: false, background: true }],
      }),
    );
    expect(settings()?.frame.apps).toBe("right");
    await waitFor(() => expect(commands("settings_save").length).toBeGreaterThan(0));
  });
});
