// @vitest-environment jsdom
/** The bookmarks page: folders, search and removal. */
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWorkspace, setWorkspaces } from "../../lib/app-state";
import type { Bookmark, Workspace } from "../../lib/contracts";
import { Bookmarks, inFolders, matches } from "./Bookmarks";

const mark = (id: string, title: string, folder: string[], workspaceId: string | null = null) =>
  ({ id, title, folder, workspaceId, url: `https://${id}.example.com/`, createdAt: 1 }) as Bookmark;
const TIDE = { id: "tide", name: "Tide tables", path: "C:\\tide" } as Workspace;
let all: Bookmark[] = [];
let removed: string[][] = [];

beforeEach(() => {
  removed = [];
  all = [
    mark("a", "Lemon tart", ["Bookmarks bar", "Kitchen"]),
    mark("b", "Sourdough", ["Bookmarks bar", "Kitchen"]),
    mark("c", "Night trains", ["Travel"]),
    mark("d", "Harmonics", [], "tide"),
  ];
  setWorkspaces([TIDE]);
  setWorkspace(null);
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  mockIPC((command, args) => {
    const given = args as { workspaceId?: string | null; ids?: string[] };
    if (command === "bookmark_list") {
      return all.filter((m) => m.workspaceId === given.workspaceId);
    }
    if (command === "bookmark_remove_many") removed.push(given.ids ?? []);
    return null;
  });
});
afterEach(() => {
  cleanup();
  clearMocks();
  setWorkspaces([]);
});

describe("bookmarks", () => {
  it("lie under their folders, and those of a project under its name", async () => {
    render(() => <Bookmarks openUrl={() => {}} />);
    await screen.findByText("Lemon tart");
    const names = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(names).toEqual(["Bookmarks bar / Kitchen", "Tide tables", "Travel"]);
  });

  it("open, are found by any of their words, and can be removed", async () => {
    const openUrl = vi.fn();
    render(() => <Bookmarks openUrl={openUrl} />);
    fireEvent.click(await screen.findByText("Night trains"));
    expect(openUrl).toHaveBeenCalledWith("https://c.example.com/");
    fireEvent.input(screen.getByRole("searchbox"), { target: { value: "kitchen tart" } });
    expect(screen.queryByText("Sourdough")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove Lemon tart" }));
    await waitFor(() => expect(removed).toEqual([["a"]]));
    await screen.findByText("No bookmarks match that.");
  });

  it("leave with their folder only after a question", async () => {
    render(() => <Bookmarks openUrl={() => {}} />);
    await screen.findByText("Sourdough");
    fireEvent.click(
      screen.getByRole("button", { name: "Remove everything in Bookmarks bar / Kitchen" }),
    );
    expect(removed).toEqual([]);
    await screen.findByText(/The 2 bookmarks in it go too/);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(removed).toEqual([["a", "b"]]));
  });

  it("keep a folder apart from a project of the same name", () => {
    const folders = inFolders(
      [mark("x", "One", ["Tide tables"]), all[3] as Bookmark],
      () => "Tide tables",
    );
    expect(folders).toHaveLength(2);
    expect(matches(all[0] as Bookmark, "TART kitchen")).toBe(true);
    expect(matches(all[0] as Bookmark, "tart travel")).toBe(false);
  });
});
