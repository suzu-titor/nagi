// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { session, setSession, setWorkspace } from "../../lib/app-state";
import type { Workspace } from "../../lib/contracts";
import { defaultSession, normalizeSession } from "../../lib/session";
import { MenuHost } from "../../ui";
import {
  bindShortcuts,
  combosOf,
  keyOwners,
  runCombo,
  shortcutFor,
  withKeys,
} from "../shell/shortcuts";
import {
  activeToolTab,
  addDevServer,
  closeToolTab,
  frameOf,
  openTerminalDrawer,
  openToolTab,
  reopenToolTab,
  resetBuildFrames,
  selectFrameForThread,
  setGoToFileOpen,
  setScriptsOpen,
  setSearchFilesOpen,
  splitToolTab,
  toggleSplitWith,
} from "../shell/tools";
import { DetailsCard } from "./DetailsCard";
import { jumpTarget, setJumpTarget } from "./editor-state";
import { FilesPane } from "./FilesPane";
import { GoToFile } from "./GoToFile";
import { ScriptsDialog } from "./Scripts";
import { SearchFiles } from "./SearchFiles";
import { EmptySurfacePicker } from "./ToolTabs";

const ipcCalls = vi.hoisted(() => [] as { command: string; args: unknown }[]);

vi.mock("../../lib/ipc", () => ({
  call: vi.fn(async (command: string, args?: unknown) => {
    ipcCalls.push({ command, args });
    if (command === "file_list") {
      return [
        { name: "src", path: "src", kind: "directory", size: 0 },
        { name: "README.md", path: "README.md", kind: "file", size: 42 },
      ];
    }
    if (command === "git_status") {
      return {
        repository: true,
        branch: "main",
        files: [{ path: "README.md", status: " M" }],
      };
    }
    if (command === "files_find") return ["src/tides.ts", "README.md"];
    if (command === "files_search") {
      return {
        lines: [{ path: "src/tides.ts", line: 12, text: "export function harbour()" }],
        cut: false,
      };
    }
    if (command === "work_apps") {
      return [
        { id: "vscode", name: "VS Code" },
        { id: "explorer", name: "File Explorer" },
      ];
    }
    if (command === "script_list") {
      return [
        {
          id: "s1",
          name: "Dev server",
          command: "pnpm dev",
          onWorktree: false,
          url: "http://localhost:5173/",
        },
      ];
    }
    if (command === "script_save") return (args as { scripts: unknown[] }).scripts;
    if (command === "work_state") {
      return {
        path: "C:\\Projects\\tide-tables",
        branch: "nagi/tides",
        base: "main",
        added: 9,
        removed: 2,
        files: 2,
        ahead: 1,
        behind: 0,
        remote: "origin/nagi/tides",
        pullRequest: {
          number: 42,
          title: "Harbour tides",
          url: "https://github.com/example/tide/pull/42",
          state: "open",
          checks: { passed: 3, failed: 0, running: 0 },
        },
        pullRequestsReason: null,
      };
    }
    return null;
  }),
  on: vi.fn(async () => () => {}),
  AppError: class AppError extends Error {},
}));

const project: Workspace = {
  id: "w1",
  name: "Tide tables",
  path: "C:\\Projects\\tide-tables",
  trusted: true,
  createdAt: 1,
  lastOpenedAt: 1,
};

beforeEach(() => {
  ipcCalls.length = 0;
  resetBuildFrames();
  setJumpTarget(null);
  setWorkspace(project);
  setSession(reconcile({ ...defaultSession(), layout: "build" }));
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
});

describe("Build-scoped shortcuts", () => {
  it("keeps Build shortcuts in their own scope without clashing with Browse shortcuts", () => {
    expect(shortcutFor("ctrl+j", "global")).toBe("ask");
    expect(shortcutFor("ctrl+j", "build")).toBe("buildTerminal");
    expect(combosOf("ask")).toEqual(["ctrl+j"]);
    expect(combosOf("buildTerminal")).toEqual(["ctrl+j"]);

    // Changing a Build shortcut does not claim a Browse shortcut's combo.
    expect(keyOwners({}, "buildTerminal", ["ctrl+l"])).toEqual([]);
    expect(keyOwners({}, "buildTerminal", ["ctrl+d"]).map((o) => o.owner.id)).toEqual([
      "buildDiff",
    ]);
    const next = withKeys({}, "buildTerminal", ["ctrl+shift+k"]);
    expect(combosOf("buildTerminal", next)).toEqual(["ctrl+shift+k"]);
    expect(combosOf("ask", next)).toEqual(["ctrl+j"]);
  });

  it("never dispatches Build-only shortcuts from a web page (runCombo)", () => {
    const buildFired = vi.fn();
    const askFired = vi.fn();
    const stop = bindShortcuts({
      buildTerminal: buildFired,
      ask: askFired,
    });
    expect(runCombo("ctrl+j")).toBe(true);
    expect(askFired).toHaveBeenCalledTimes(1);
    expect(buildFired).not.toHaveBeenCalled();
    stop();
  });
});

describe("per-thread panel tabs and two tools at once", () => {
  it("remembers open tabs, splits two tools side-by-side, and reopens closed tabs", () => {
    selectFrameForThread("thread-a");
    openToolTab("changes");
    toggleSplitWith("preview");
    expect(activeToolTab()?.tool).toBe("changes");
    expect(splitToolTab()?.tool).toBe("preview");

    // Switching threads remembers each thread's own panel state.
    selectFrameForThread("thread-b");
    expect(activeToolTab()).toBeNull();
    openToolTab("files");
    expect(activeToolTab()?.tool).toBe("files");

    selectFrameForThread("thread-a");
    expect(activeToolTab()?.tool).toBe("changes");
    expect(splitToolTab()?.tool).toBe("preview");

    // Closing and reopening a tab restores it.
    const id = activeToolTab()?.id ?? "";
    closeToolTab(id);
    expect(reopenToolTab()).toBe(true);
    expect(activeToolTab()?.tool).toBe("changes");
  });

  it("keeps what stood open for the next start, and for a conversation that was only begun", () => {
    const tools = () => frameOf().tabs.map((t) => t.tool);
    selectFrameForThread(null);
    openToolTab("files");
    openToolTab("changes");
    openTerminalDrawer();
    selectFrameForThread("begun", true);
    expect([tools(), frameOf().terminalOpen]).toEqual([["files", "changes"], true]);
    selectFrameForThread(null);
    expect(frameOf()).toMatchObject({ tabs: [], terminalOpen: false });

    // As a restart does: only the session is left.
    const saved = normalizeSession(JSON.parse(JSON.stringify(session)));
    resetBuildFrames();
    setSession("buildFrames", reconcile(saved.buildFrames));
    selectFrameForThread("begun");
    expect(tools()).toEqual(["files", "changes"]);
    expect(activeToolTab()?.tool).toBe("changes");
    expect(frameOf()).toMatchObject({ panelOpen: true, terminalOpen: true });
    selectFrameForThread("another");
    expect(tools()).toEqual([]);
  });

  it("opens a surface from the empty picker by pressing its single letter", () => {
    render(() => <EmptySurfacePicker />);
    const picker = screen.getByRole("region", { name: "Open a surface" });
    fireEvent.keyDown(picker, { key: "d" });
    expect(activeToolTab()?.tool).toBe("changes");
  });
});

describe("GoToFile and SearchFiles", () => {
  it("opens a file from GoToFile and jumps to line from SearchFiles", async () => {
    setGoToFileOpen(true);
    render(() => (
      <>
        <GoToFile />
        <SearchFiles />
      </>
    ));
    const item = await screen.findByRole("option", { name: /tides\.ts/ });
    fireEvent.click(item);
    expect(activeToolTab()?.tool).toBe("editor");

    setSearchFilesOpen(true);
    const input = await screen.findByLabelText("Search text in project files");
    fireEvent.input(input, { target: { value: "harbour" } });
    const match = await screen.findByRole("option", { name: /src\/tides\.ts/ });
    fireEvent.click(match);
    expect(jumpTarget()?.path).toBe("src/tides.ts");
    expect(jumpTarget()?.line).toBe(12);
  });
});

describe("FilesPane with Git colours, create and Recycle Bin delete", () => {
  it("colours changed files and supports creating and moving to Recycle Bin", async () => {
    render(() => (
      <>
        <FilesPane onOpen={() => {}} />
        <MenuHost />
      </>
    ));
    const readme = await screen.findByRole("treeitem", { name: /README\.md/ });
    await waitFor(() => expect(readme.getAttribute("data-git")).toBe("modified"));

    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    const nameInput = screen.getByLabelText("New file name");
    fireEvent.input(nameInput, { target: { value: "notes.md" } });
    const form = nameInput.closest("form");
    if (form) fireEvent.submit(form);
    await waitFor(() =>
      expect(ipcCalls).toContainEqual({
        command: "file_create",
        args: { workspaceId: "w1", path: "notes.md", folder: false },
      }),
    );

    fireEvent.keyDown(readme, { key: "Delete" });
    const confirmBtn = await screen.findByRole("button", { name: "Move to Recycle Bin" });
    fireEvent.click(confirmBtn);
    await waitFor(() =>
      expect(ipcCalls).toContainEqual({
        command: "file_delete",
        args: { workspaceId: "w1", path: "README.md" },
      }),
    );
  });
});

describe("DetailsCard and ScriptsDialog", () => {
  it("shows Open in apps, project scripts, and detected dev servers", async () => {
    const onOpenUrl = vi.fn();
    addDevServer("term-1", "http://localhost:5173/");
    render(() => (
      <>
        <DetailsCard onOpenUrl={onOpenUrl} onTrust={() => {}} />
        <ScriptsDialog />
        <MenuHost />
      </>
    ));
    expect(await screen.findByRole("button", { name: "Open in VS Code" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: /Dev server/ })).toBeTruthy();
    const serverBtn = screen.getByRole("button", { name: /localhost:5173.*Open/ });
    fireEvent.click(serverBtn);
    expect(onOpenUrl).toHaveBeenCalledWith("http://localhost:5173/");

    setScriptsOpen(true);
    expect(await screen.findByRole("dialog", { name: "Project scripts" })).toBeTruthy();
  });
});
