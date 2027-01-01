// @vitest-environment jsdom
/** What a person does in Settings, and what Nagi asks and remembers on its behalf. */

import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { systemHandlers } from "../../dev/mock-system";
import {
  session,
  setSession,
  setSettings,
  setTabs,
  settings,
  setWorkspace,
  setWorkspaces,
} from "../../lib/app-state";
import type { Settings, Tab, Workspace } from "../../lib/contracts";
import { defaultSession } from "../../lib/session";
import { SETTINGS } from "../../lib/settings";
import { ToastHost } from "../../ui";
import {
  closeSettings,
  DownloadsButton,
  freshStart,
  openSettings,
  SettingsLayers,
  startUp,
} from ".";
import { forgetOpened } from "./startup";

configure({ asyncUtilTimeout: 5_000 });

type Args = Record<string, unknown>;
let calls: { command: string; args: Args }[] = [];
let answer: Record<string, (args: Args) => unknown> = {};
const sent = (command: string) => calls.filter((c) => c.command === command).map((c) => c.args);
const saved = () => sent("settings_save").at(-1)?.settings as Settings | undefined;

const project: Workspace = {
  id: "w1",
  name: "Tide tables",
  path: "C:\\Projects\\tides",
  trusted: true,
  createdAt: 1,
  lastOpenedAt: 1,
};
const tab = (id: string, patch: Partial<Tab> = {}): Tab => ({
  id,
  workspaceId: "w1",
  url: `https://${id}.example.org/`,
  title: id,
  position: 0,
  pinned: false,
  scrollY: 0,
  lastActiveAt: 1,
  ...patch,
});

const actions = { openWorkspace: vi.fn(), newTab: vi.fn(), selectTab: vi.fn(), closeTab: vi.fn() };

function start(changes: Partial<Settings> = {}) {
  setSettings({ ...structuredClone(SETTINGS), ...changes });
  return render(() => (
    <>
      <button type="button">Elsewhere</button>
      <DownloadsButton />
      <SettingsLayers actions={actions} />
      <ToastHost />
    </>
  ));
}

const press = (
  key: string,
  extra: Partial<KeyboardEventInit> = {},
  target: Element = document.body,
) => fireEvent.keyDown(target, { key, ...extra });
const sheet = () => screen.getByRole("dialog", { name: "Settings" });
const searchField = () => screen.getByRole("searchbox", { name: "Search settings" });
const goTo = (category: string) =>
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Settings categories" })).getByRole("button", {
      name: category,
    }),
  );

beforeEach(() => {
  calls = [];
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
  const system = systemHandlers(() => settings() ?? SETTINGS, "w1") as unknown as typeof answer;
  answer = { ...system };
  mockIPC(
    (command, args) => {
      calls.push({ command, args: (args ?? {}) as Args });
      return answer[command]?.((args ?? {}) as Args) ?? null;
    },
    { shouldMockEvents: true },
  );
  setWorkspaces([project]);
  setWorkspace(project);
  setSession(reconcile(defaultSession()));
  setTabs(reconcile([]));
  for (const fn of Object.values(actions)) fn.mockReset();
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  forgetOpened();
});

afterEach(async () => {
  closeSettings();
  cleanup();
  // Listeners are taken down a tick later, while the mock still has to be there.
  await new Promise((done) => setTimeout(done, 0));
  clearMocks();
  setSettings(null);
  setWorkspace(null);
});

describe("opening and moving around", () => {
  it("opens with Ctrl+, ready to search, and Escape gives the keyboard back", async () => {
    start();
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();
    press(",", { ctrlKey: true, code: "Comma" }, elsewhere);
    expect(sheet()).toBeTruthy();
    expect(document.activeElement).toBe(searchField());
    expect(elsewhere.inert).toBe(true);
    press("Escape", {}, searchField());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(elsewhere));
    expect(elsewhere.inert).toBeFalsy();
  });

  it("lists every category, and shows one at a time", () => {
    start();
    openSettings("general");
    const nav = within(screen.getByRole("navigation", { name: "Settings categories" }));
    const names = nav.getAllByRole("button").map((b) => b.textContent);
    expect(names).toContain("Keyboard");
    expect(names).toContain("Applications");
    goTo("Performance");
    expect(screen.getByRole("heading", { name: "Performance" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "When Nagi opens" })).toBeNull();
  });

  it("finds a setting by another word for it and opens at it", async () => {
    start();
    openSettings("general");
    fireEvent.input(searchField(), { target: { value: "dark mode" } });
    const appearance = await screen.findByRole("region", { name: "Appearance" });
    expect(within(appearance).getByText("Light or dark")).toBeTruthy();
    expect(screen.getByText(/matching settings/)).toBeTruthy();
    press("Enter", {}, searchField());
    await waitFor(() => expect((searchField() as HTMLInputElement).value).toBe(""));
    await waitFor(() =>
      expect(document.activeElement?.closest("[data-setting]")?.textContent).toContain(
        "Light or dark",
      ),
    );
  });

  it("finds what each feature brought with it, under its category", async () => {
    start();
    openSettings("general");
    for (const [words, category, row] of [
      ["compact", "Layout", "Hide sidebar automatically"],
      ["helpers at once", "AI and agents", "Helpers at once"],
      ["selected text", "AI and agents", "Use selected text"],
      ["line width", "Research and notebooks", "Line width"],
      ["assistant read pages", "Privacy and security", "AI access by site"],
      ["phishing", "Privacy and security", "Warn about dangerous sites and downloads"],
      ["analog", "New tab", "Clock style"],
      ["wallpaper", "New tab", "Start over"],
      ["new tab seconds", "New tab", "Seconds"],
      ["rail side", "Applications", "Side of the window"],
      ["app rail", "Keyboard", "Show or hide the app rail"],
      ["mode 1", "Keyboard", "Mode 1 in the sidebar"],
    ] as const) {
      fireEvent.input(searchField(), { target: { value: words } });
      const found = await screen.findByRole("region", { name: category });
      await waitFor(() =>
        expect(within(found).getByText(row).closest("[data-hit]"), words).toBeTruthy(),
      );
    }
    // "Mode" also begins "model", but the row of that name is what Enter opens.
    expect(document.querySelector("[data-active]")?.textContent).toContain("Mode 1 in the sidebar");
  });

  it("leads from Performance to the apps that may run in the background", () => {
    const app = {
      known: null,
      icon: null,
      pinned: false,
      background: false,
      notify: true,
      muted: false,
      width: 420,
    };
    start({
      apps: {
        ...SETTINGS.apps,
        items: [{ ...{ id: "a1", title: "Chat", url: "https://chat.example.org/" }, ...app }],
      },
    });
    openSettings("performance");
    expect(screen.getByText("Apps in the background")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Choose" }));
    expect(screen.getByRole("checkbox", { name: "Keep running" })).toBeTruthy();
  });

  it("follows a button in a row that was found to where it leads", async () => {
    start();
    openSettings("general");
    for (const [words, button, page] of [
      ["downloads", "Show downloads", "Downloads"],
      ["bookmarks", "Show bookmarks", "Bookmarks"],
      ["history", "Show history", "History"],
    ] as const) {
      fireEvent.input(searchField(), { target: { value: words } });
      await waitFor(() =>
        expect(screen.getByRole("button", { name: button }).closest("[data-hit]")).toBeTruthy(),
      );
      fireEvent.click(screen.getByRole("button", { name: button }));
      expect(screen.getByRole("heading", { name: page, level: 2 })).toBeTruthy();
      expect((searchField() as HTMLInputElement).value).toBe("");
      expect(screen.queryByRole("button", { name: button })).toBeNull();
    }
  });

  it("says when nothing matches, and Escape clears the search before closing", () => {
    start();
    openSettings("general");
    fireEvent.input(searchField(), { target: { value: "zzzz" } });
    return waitFor(() => expect(screen.getByText(/No settings match/)).toBeTruthy()).then(() => {
      press("Escape", {}, searchField());
      expect((searchField() as HTMLInputElement).value).toBe("");
      expect(sheet()).toBeTruthy();
    });
  });
});

describe("privacy", () => {
  it("searches the history, removes a page and goes back", async () => {
    start();
    openSettings("privacy", "history");
    await screen.findByText("Station data format");
    fireEvent.input(screen.getByRole("searchbox", { name: "Search history" }), {
      target: { value: "station" },
    });
    await waitFor(() => expect(screen.queryByText("Harmonic constituents")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Remove Station data format/ }));
    await waitFor(() => expect(screen.getByText("No pages match that.")).toBeTruthy());
    fireEvent.click(
      within(screen.getByRole("main")).getByRole("button", { name: "Privacy and security" }),
    );
    expect(screen.queryByRole("searchbox", { name: "Search history" })).toBeNull();
  });

  it("clears the kinds and time chosen, and not before one is chosen", async () => {
    start();
    openSettings("privacy", "history");
    await screen.findByText("Station data format");
    fireEvent.click(screen.getByRole("button", { name: "Clear browsing data…" }));
    const clear = screen.getByRole("button", { name: "Clear" }) as HTMLButtonElement;
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    for (const box of boxes) if (box.checked) fireEvent.click(box);
    expect(clear.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /History/ }));
    const span = screen.getByRole("combobox", { name: "Time" }) as HTMLSelectElement;
    span.selectedIndex = span.options.length - 1;
    fireEvent.change(span);
    fireEvent.click(clear);
    await waitFor(() =>
      expect(sent("browsing_data_clear")).toEqual([{ kinds: ["history"], span: "all" }]),
    );
    await waitFor(() => expect(screen.getByText(/No history yet/)).toBeTruthy());
  });

  it("changes what a site may do", async () => {
    start();
    openSettings("privacy", "permissions");
    const select = (await screen.findByRole("combobox", {
      name: "Notifications for https://ocean.example.org",
    })) as HTMLSelectElement;
    select.selectedIndex = 1;
    fireEvent.change(select);
    await waitFor(() =>
      expect(sent("permissions_set")).toEqual([
        { origin: "https://ocean.example.org", kind: "notifications", state: "deny" },
      ]),
    );
  });

  it("offers only what its own Chromium can do about dangerous sites and trackers", async () => {
    vi.stubGlobal("__NAGI_CHROMIUM__", true);
    try {
      start();
      openSettings("privacy");
      expect(await screen.findByText(/Microsoft SmartScreen is not in this edition/)).toBeTruthy();
      expect(
        screen.queryByRole("switch", { name: "Warn about dangerous sites and downloads" }),
      ).toBeNull();
      const tracking = (await screen.findByRole("combobox", {
        name: "Tracking prevention",
      })) as HTMLSelectElement;
      tracking.selectedIndex = 3;
      fireEvent.change(tracking);
      await waitFor(() => expect(saved()?.privacy.tracking).toBe("strict"));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("toggles dangerous site warnings and offers to restart when changed", async () => {
    start();
    openSettings("privacy");
    const toggle = (await screen.findByRole("switch", {
      name: "Warn about dangerous sites and downloads",
    })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.queryByRole("button", { name: "Restart now" })).toBeNull();
    fireEvent.click(toggle);
    await waitFor(() => expect(saved()?.privacy.smartScreen).toBe(true));
    const restart = await screen.findByRole("button", { name: "Restart now" });
    expect(restart).toBeTruthy();
    fireEvent.click(toggle);
    await waitFor(() => expect(saved()?.privacy.smartScreen).toBe(false));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Restart now" })).toBeNull());
  });
});

describe("keyboard shortcuts", () => {
  const change = (action: string) =>
    fireEvent.click(screen.getByRole("button", { name: `Change the keys for ${action}` }));
  const forwarded = () => (sent("keys_forward").at(-1)?.combos ?? []) as string[];

  it("takes new keys, saves them and tells pages about them", async () => {
    start();
    openSettings("keyboard");
    await waitFor(() => expect(forwarded()).toContain("ctrl+t"));
    change("New tab");
    press("y", { ctrlKey: true, shiftKey: true, code: "KeyY" });
    await waitFor(() => expect(saved()?.keys).toEqual({ newTab: "ctrl+shift+y" }));
    expect(forwarded()).toContain("ctrl+shift+y");
    expect(forwarded()).not.toContain("ctrl+t");
  });

  it("asks before taking keys from another action", async () => {
    start();
    openSettings("keyboard");
    change("New tab");
    press("w", { ctrlKey: true, code: "KeyW" });
    expect(screen.getByText(/Ctrl\+W is “Close tab”/)).toBeTruthy();
    expect(saved()).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Use here" }));
    await waitFor(() => expect(saved()?.keys).toEqual({ closeTab: null, newTab: "ctrl+w" }));
  });

  it("puts one action back and leaves the other changes alone", async () => {
    start({ keys: { newTab: "f8", closeTab: "f7" } });
    openSettings("keyboard");
    fireEvent.click(screen.getByRole("button", { name: "Reset the keys for New tab" }));
    await waitFor(() => expect(saved()?.keys).toEqual({ closeTab: "f7" }));
  });

  it("refuses keys that typing needs, and resets everything", async () => {
    start({ keys: { newTab: "ctrl+shift+y" } });
    openSettings("keyboard");
    change("Close tab");
    press("c", { ctrlKey: true, code: "KeyC" });
    expect(screen.getByText(/kept for copying/)).toBeTruthy();
    press("Escape");
    expect(sheet()).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reset all shortcuts" }));
    await waitFor(() => expect(saved()?.keys).toEqual({}));
  });
});

describe("downloads", () => {
  it("appear in the bar as they arrive and lead to the whole list", async () => {
    answer.downloads_list = () => [];
    start();
    await waitFor(() => expect(screen.queryByRole("button", { name: /Downloads/ })).toBeNull());
    await emit("download:updated", {
      id: "d9",
      url: "https://data.example.net/a.csv",
      fileName: "a.csv",
      path: "C:\\Users\\example\\Downloads\\a.csv",
      mimeType: "text/csv",
      bytesReceived: 500,
      totalBytes: 1000,
      state: "in_progress",
      canResume: false,
      error: null,
      startedAt: Date.now(),
      endedAt: null,
      fileExists: false,
    });
    fireEvent.click(await screen.findByRole("button", { name: /Downloads/ }));
    const list = within(screen.getByRole("dialog", { name: "Downloads" }));
    expect(list.getByText("a.csv")).toBeTruthy();
    fireEvent.click(list.getByRole("button", { name: "All downloads" }));
    expect(within(sheet()).getByRole("heading", { name: "Downloads" })).toBeTruthy();
  });

  it("shows on the button that a download began, and then that it is there", async () => {
    answer.downloads_list = () => [];
    start();
    const file = (state: string, id = "q1") =>
      emit("download:updated", {
        id,
        url: "https://data.example.net/b.csv",
        fileName: `${id}.csv`,
        path: `C:\\Users\\example\\Downloads\\${id}.csv`,
        mimeType: "text/csv",
        bytesReceived: 10,
        totalBytes: 10,
        state,
        canResume: false,
        error: null,
        startedAt: Date.now(),
        endedAt: null,
        fileExists: state === "completed",
      });
    const sign = () => document.querySelector<HTMLElement>(".dl-sign")?.dataset.kind;
    await file("in_progress");
    // A small file is there at once, and its start is still seen.
    await file("completed");
    expect(sign()).toBe("began");
    expect(screen.getByText("Downloading q1.csv")).toBeTruthy();
    await waitFor(() => expect(sign()).toBe("done"), { timeout: 2_500 });
    await waitFor(() => expect(sign()).toBeUndefined(), { timeout: 2_500 });
    // One that is called off never arrives.
    await file("in_progress", "q2");
    await file("cancelled", "q2");
    await waitFor(() => expect(sign()).toBeUndefined(), { timeout: 2_500 });
    expect(screen.queryByText("Downloaded q2.csv")).toBeNull();
  });

  it("tells the user right away when a download is blocked as unsafe", async () => {
    answer.downloads_list = () => [];
    start();
    await waitFor(() => expect(screen.queryByRole("button", { name: /Downloads/ })).toBeNull());
    await emit("download:updated", {
      id: "d-bad",
      url: "https://nav.smartscreen.msft.net/download/malwaredemo/freevideo.exe",
      fileName: "freevideo.exe",
      path: "C:\\Users\\example\\Downloads\\freevideo.exe",
      mimeType: "application/octet-stream",
      bytesReceived: 0,
      totalBytes: 34304,
      state: "failed",
      canResume: false,
      error: "Blocked as unsafe by Microsoft SmartScreen.",
      startedAt: Date.now(),
      endedAt: Date.now(),
      fileExists: false,
    });
    expect(
      await screen.findByText(
        /freevideo\.exe was not saved\. Blocked as unsafe by Microsoft SmartScreen\./,
      ),
    ).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /Downloads/ }));
    const list = within(screen.getByRole("dialog", { name: "Downloads" }));
    expect(list.getByText("Blocked as unsafe by Microsoft SmartScreen.")).toBeTruthy();
  });
});

describe("a site asking", () => {
  const ask = (tabId: string) =>
    emit("site:permission", {
      requestId: `r-${tabId}`,
      tabId,
      origin: "https://ocean.example.org",
      kind: "location",
    });
  beforeEach(() => setSession({ activeTabId: "t1" }));
  const answers = () => sent("permission_respond");

  it("is answered next to the page, but not with Allow straight away", async () => {
    start();
    await ask("t1");
    const card = within(await screen.findByRole("alertdialog"));
    expect(card.getByText(/wants to know where you are/)).toBeTruthy();
    expect((card.getByRole("button", { name: "Allow" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(card.getByRole("button", { name: "Block" }));
    await waitFor(() =>
      expect(answers()).toEqual([{ requestId: "r-t1", allow: false, remember: true }]),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("is refused just this once by Escape", async () => {
    start();
    await ask("t1");
    press("Escape", {}, await screen.findByRole("alertdialog"));
    await waitFor(() =>
      expect(answers()).toEqual([{ requestId: "r-t1", allow: false, remember: false }]),
    );
  });

  it("waits while its page is not the one on screen", async () => {
    start();
    await ask("t2");
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    setSession({ activeTabId: "t2" });
    expect(session.activeTabId).toBe("t2");
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
  });
});

describe("starting", () => {
  it("returns to the last project only when asked to", async () => {
    start();
    await startUp(actions);
    expect(actions.openWorkspace).not.toHaveBeenCalled();
    setSettings({
      ...structuredClone(SETTINGS),
      general: { ...SETTINGS.general, startup: "resume" },
    });
    await startUp(actions);
    expect(actions.openWorkspace).toHaveBeenCalledWith(project);
  });

  it("opens a link handed over by another program in a tab", async () => {
    start();
    await new Promise((done) => setTimeout(done, 0));
    await emit("app:open-url", { url: "https://link.example.org/" });
    await waitFor(() => expect(actions.newTab).toHaveBeenCalledWith("https://link.example.org/"));
  });

  it("goes back to the project, with its tabs, after the window had to be loaded again", async () => {
    setSettings({
      ...structuredClone(SETTINGS),
      general: { ...SETTINGS.general, restoreTabs: false },
    });
    answer.app_startup = () => ({
      startup: "resume",
      restoreTabs: false,
      hardwareAccelerationActive: true,
      smartScreenActive: false,
      lastWorkspaceId: project.id,
      launchUrls: [],
      recovered: true,
    });
    await startUp(actions);
    expect(actions.openWorkspace).toHaveBeenCalledWith(project);
    setTabs(reconcile([tab("a"), tab("c")]));
    await freshStart(actions);
    expect(actions.closeTab).not.toHaveBeenCalled();
  });

  it("closes the old tabs once, and never pinned ones, when tabs are not brought back", async () => {
    setSettings({
      ...structuredClone(SETTINGS),
      general: { ...SETTINGS.general, restoreTabs: false },
    });
    setTabs(reconcile([tab("a"), tab("b", { pinned: true }), tab("c")]));
    await freshStart(actions);
    expect(actions.newTab).toHaveBeenCalledTimes(1);
    expect(actions.closeTab.mock.calls).toEqual([["a"], ["c"]]);
    await freshStart(actions);
    expect(actions.newTab).toHaveBeenCalledTimes(1);
  });

  it("begins with a new tab where all the others are pinned", async () => {
    setSettings({
      ...structuredClone(SETTINGS),
      general: { ...SETTINGS.general, restoreTabs: false },
    });
    setTabs(reconcile([tab("a", { pinned: true })]));
    await freshStart(actions);
    expect(actions.newTab).toHaveBeenCalledTimes(1);
    expect(actions.closeTab).not.toHaveBeenCalled();
  });
});
