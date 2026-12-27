// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { areaOf } from "../features/windows/follow";
import { defaultSession, partOf } from "./session";

const { call } = vi.hoisted(() => ({ call: vi.fn(async () => null) }));
vi.mock("./ipc", async (original) => ({ ...(await original<object>()), call }));
const windows = await import("./windows");

afterEach(() => {
  windows.setOwnWindow(null);
  windows.setExtraWindows([]);
  call.mockClear();
});

describe("which window has what", () => {
  it("leaves the main window with whatever has not left", () => {
    expect(windows.modesHere()).toEqual(["browse", "research", "build"]);
    windows.setExtraWindows([
      { label: "win-1", mode: "build" },
      { label: "win-2", mode: null },
    ]);
    expect(windows.modesHere()).toEqual(["browse", "research"]);
    expect(windows.isMain()).toBe(true);
  });

  it("gives a window of its own one mode, and one of tabs none", () => {
    windows.setOwnWindow({ label: "win-1", mode: "build" });
    expect(windows.modesHere()).toEqual(["build"]);
    expect(windows.isAway("browse")).toBe(true);
    windows.setOwnWindow({ label: "win-2", mode: null });
    expect(windows.modesHere()).toEqual([]);
    expect(windows.tabsOnly()).toBe(true);
  });

  it("sends what belongs to a mode to the window that has it, and nothing otherwise", () => {
    const task = { kind: "notebook", notebookId: "b1", noteId: null } as const;
    expect(windows.elsewhere("research", task)).toBe(false);
    expect(call).not.toHaveBeenCalled();
    windows.setExtraWindows([{ label: "win-1", mode: "research" }]);
    expect(windows.elsewhere("research", task)).toBe(true);
    expect(call).toHaveBeenCalledWith("window_hand", { mode: "research", task });
  });

  it("closes the others only from the main window, and only when there are any", async () => {
    await windows.comeHome();
    expect(call).not.toHaveBeenCalled();
    windows.setExtraWindows([{ label: "win-1", mode: null }]);
    await windows.comeHome();
    expect(call).toHaveBeenCalledWith("windows_home");
  });
});

describe("a mode that comes back", () => {
  it("brings its own part and leaves the rest as it is here", () => {
    const here = defaultSession();
    here.activeTabId = "here";
    here.talks.browse.threadId = "talk-here";
    const there = defaultSession();
    there.activeTabId = "there";
    there.activeFile = "index.html";
    there.talks.build.threadId = "build-there";
    there.talks.browse.threadId = "old";
    const back = partOf("build", there, here);
    expect(back.activeFile).toBe("index.html");
    expect(back).not.toHaveProperty("activeTabId");
    expect(back.talks?.build.threadId).toBe("build-there");
    expect(back.talks?.browse.threadId).toBe("talk-here");
  });
});

describe("what other windows read again", () => {
  it.each([
    ["thread_rename", "threads"],
    ["bookmark_add", "bookmarks"],
    ["note_save", "notes"],
    ["research_create", "research"],
    ["tab_group_save", "groups"],
    ["tab_reorder", "groups"],
    ["workspace_forget", "projects"],
  ] as const)("after %s it is the %s", (command, area) => {
    expect(areaOf(command)).toBe(area);
  });
  it.each([
    "thread_list",
    "bookmark_list",
    "note_list",
    "research_list",
    "tab_group_list",
    "file_read",
  ])("after %s it is nothing", (command) => expect(areaOf(command)).toBeUndefined());
});
