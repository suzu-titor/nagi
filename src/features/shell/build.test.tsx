// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { session, setSession, setTabs, setWorkspace, setWorkspaces } from "../../lib/app-state";
import type { ThreadSummary, Workspace } from "../../lib/contracts";
import { defaultSession } from "../../lib/session";
import { MenuHost } from "../../ui";
import { focusComposer, showWorkspace } from "../conversation";
import { Shell } from "./Shell";
import { resetBuildFrames } from "./tools";
import type { ShellActions, ShellPanes } from "./types";

const calls = vi.hoisted(() => [] as { command: string; args: unknown }[]);

vi.mock("../../lib/ipc", () => ({
  call: vi.fn(async (command: string, args?: { workspaceId?: string }) => {
    calls.push({ command, args });
    if (command === "thread_list")
      return threads.filter((t) => t.workspaceId === args?.workspaceId);
    if (command === "rail_load") return { projects: looks, threads };
    if (command === "git_status") return { repository: true, branch: "main", files: [] };
    if (command === "work_apps") return [{ id: "explorer", name: "File Explorer" }];
    if (command === "files_find") return ["src/tides.ts", "README.md"];
    if (command === "files_search")
      return {
        lines: [{ path: "src/tides.ts", line: 4, text: "export function harbour()" }],
        cut: false,
      };
    return command.endsWith("_list") ? [] : null;
  }),
  on: vi.fn(async () => () => {}),
  AppError: class AppError extends Error {},
}));

// The real message box belongs to the conversation; here it is a stand-in.
vi.mock("../conversation", async (actual) => ({
  ...(await actual<typeof import("../conversation")>()),
  focusComposer: vi.fn(() =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(".cv-composer textarea")?.focus(),
    ),
  ),
}));

const project = (id: string, name: string, path: string | null): Workspace => ({
  id,
  name,
  path,
  trusted: path !== null,
  createdAt: 1,
  lastOpenedAt: 1,
});
const harbour = project("harbour", "Harbour tides", "/projects/harbour");
const lights = project("lights", "Pier lights", "/projects/lights");
const browsing = project("browsing", "Browsing", null);

const thread = (id: string, workspaceId: string, title: string) =>
  ({
    id,
    workspaceId,
    title,
    origin: "build",
    state: null,
    reviewOpen: false,
    activeAt: 1,
  }) as ThreadSummary;
const threads = [
  thread("t1", "harbour", "Show sill times"),
  thread("t2", "harbour", "Print the week"),
  thread("t3", "lights", "Dim the lamps"),
];

const looks = ["harbour", "lights"].map((workspaceId) => ({
  ...{ workspaceId, branch: "main", logo: null, folded: false },
}));

const panes: ShellPanes = {
  browser: () => <div>The page</div>,
  preview: () => <div>The preview</div>,
  research: () => <p>Research desk</p>,
  researchList: () => <p>Research list</p>,
  notebook: () => <div>The notebook</div>,
  changes: () => <div>The changes</div>,
  files: () => <div>The files</div>,
  editor: () => <div>The editor</div>,
  terminal: () => <div>The terminal</div>,
  conversation: (props) => (
    <div class="cv">
      <button type="button" onClick={() => props.onBuild()}>
        Build from this
      </button>
      <div class="cv-composer">
        <textarea aria-label="Message" />
      </div>
    </div>
  ),
};

const actions = new Proxy({} as ShellActions, { get: () => vi.fn(async () => {}) });

async function open(width: number, layout: "browse" | "build" = "build") {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  resetBuildFrames();
  setWorkspace(harbour);
  setWorkspaces([harbour, lights, browsing]);
  setTabs(
    reconcile([
      {
        id: "tab",
        workspaceId: "harbour",
        url: "https://example.com/",
        title: "Example",
        position: 0,
        pinned: false,
        scrollY: 0,
        lastActiveAt: 1,
      },
    ]),
  );
  setSession(reconcile({ ...defaultSession(), layout, activeTabId: "tab" }));
  const view = render(() => (
    <>
      <Shell panes={panes} actions={actions} onSettings={() => {}} />
      <MenuHost />
    </>
  ));
  await showWorkspace();
  return view;
}

const panelControl = (name: string) =>
  within(screen.getByRole("toolbar", { name: "Panel controls" })).getByRole("button", { name });
const message = () => screen.getByLabelText("Message") as HTMLTextAreaElement;
/** Whether a person can see it: nothing above it is hidden. */
const visible = (el: HTMLElement) => !el.closest("[hidden]");
const press = (
  key: string,
  code: string,
  mods: { ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean } = { ctrlKey: true },
  on: Element = document.body,
) => fireEvent.keyDown(on, { key, code, ...mods });

beforeEach(() => {
  calls.length = 0;
  vi.mocked(focusComposer).mockClear();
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
  vi.unstubAllGlobals();
});

describe("the Build rail", () => {
  it("lists the conversations of every project in one flat list", async () => {
    await open(1440);
    const list = screen.getByRole("list", { name: "Active conversations" });
    expect(await within(list).findByRole("button", { name: "Show sill times" })).toBeTruthy();
    expect(within(list).getByRole("button", { name: "Print the week" })).toBeTruthy();
    expect(within(list).getByRole("button", { name: "Dim the lamps" })).toBeTruthy();
    expect(screen.queryByText("Browsing")).toBeNull();
  });

  it("is hidden and shown with Ctrl+B", async () => {
    await open(1440);
    press("b", "KeyB");
    expect(screen.queryByRole("navigation", { name: "Conversations" })).toBeNull();
    press("b", "KeyB");
    expect(screen.getByRole("navigation", { name: "Conversations" })).toBeTruthy();
  });
});

describe("T3-style Build frame controls", () => {
  it("opens the empty right panel surface picker and opens a surface on click or letter", async () => {
    await open(1440);
    fireEvent.click(panelControl("Right panel"));
    expect(screen.getByText("Open a surface")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Changes/ }));
    expect(visible(screen.getByText("The changes"))).toBe(true);
    expect(visible(message())).toBe(true);
    fireEvent.click(panelControl("Right panel"));
    expect(screen.queryByText("The changes")).toBeNull();
  });

  it("opens the bottom terminal drawer and keeps it alive when hidden", async () => {
    await open(1440);
    fireEvent.click(panelControl("Terminal"));
    const terminal = screen.getByText("The terminal");
    expect(visible(terminal)).toBe(true);
    fireEvent.click(panelControl("Terminal"));
    expect(visible(terminal)).toBe(false);
    fireEvent.click(panelControl("Terminal"));
    expect(screen.getByText("The terminal")).toBe(terminal);
    expect(visible(terminal)).toBe(true);
  });

  it("toggles the floating Details card without disturbing the conversation", async () => {
    await open(1440);
    expect(screen.queryByRole("complementary", { name: "Conversation details" })).toBeNull();
    fireEvent.click(panelControl("Details"));
    expect(screen.getByRole("complementary", { name: "Conversation details" })).toBeTruthy();
    expect(visible(message())).toBe(true);
    fireEvent.click(panelControl("Details"));
    expect(screen.queryByRole("complementary", { name: "Conversation details" })).toBeNull();
  });

  it("maximizes the right panel with Ctrl+Alt+E and restores it", async () => {
    await open(1440);
    press("d", "KeyD");
    expect(visible(screen.getByText("The changes"))).toBe(true);
    expect(visible(message())).toBe(true);
    press("e", "KeyE", { ctrlKey: true, altKey: true });
    expect(visible(message())).toBe(false);
    expect(visible(screen.getByText("The changes"))).toBe(true);
    press("e", "KeyE", { ctrlKey: true, altKey: true });
    expect(visible(message())).toBe(true);
  });

  it("reopens a closed tool tab with Ctrl+Shift+T", async () => {
    await open(1440);
    press("d", "KeyD");
    expect(visible(screen.getByText("The changes"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Close Changes" }));
    expect(screen.getByText("Open a surface")).toBeTruthy();
    press("t", "KeyT", { ctrlKey: true, shiftKey: true });
    expect(visible(screen.getByText("The changes"))).toBe(true);
  });

  it("overlays the right panel on narrow windows and returns to conversation", async () => {
    await open(1024);
    fireEvent.input(message(), { target: { value: "half a thought" } });
    press("d", "KeyD");
    expect(visible(screen.getByText("The changes"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Back to conversation" }));
    expect(visible(message())).toBe(true);
    expect(message().value).toBe("half a thought");
    expect(session.buildTool).toBeNull();
  });
});

describe("Build-scoped keys", () => {
  it("Ctrl+J toggles the terminal drawer in Build, and opens Ask Nagi in Browse", async () => {
    await open(1440, "build");
    press("j", "KeyJ");
    expect(visible(screen.getByText("The terminal"))).toBe(true);
    press("j", "KeyJ");
    expect(visible(screen.getByText("The terminal"))).toBe(false);
    cleanup();

    await open(1440, "browse");
    press("j", "KeyJ");
    await waitFor(() => expect(document.activeElement).toBe(message()));
    expect(screen.getByRole("complementary", { name: "Ask Nagi" })).toBeTruthy();
    fireEvent.keyDown(message(), { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Ask Nagi" })).toBeNull();
    // The page takes the keyboard once it is up again.
    await waitFor(() =>
      expect(calls).toContainEqual({ command: "browser_focus", args: { id: "tab" } }),
    );
  });

  it("Ctrl+P opens Go to file and Ctrl+Shift+F opens Search project contents in Build", async () => {
    await open(1440, "build");
    press("p", "KeyP");
    const goTo = await screen.findByRole("dialog", { name: "Go to file" });
    expect(goTo).toBeTruthy();
    fireEvent.click(within(goTo).getByRole("button", { name: "Close" }));

    press("f", "KeyF", { ctrlKey: true, shiftKey: true });
    expect(await screen.findByRole("dialog", { name: "Search project contents" })).toBeTruthy();
  });

  it("Escape leaves a wide panel open and focuses the message box", async () => {
    await open(1440);
    press("d", "KeyD");
    fireEvent.keyDown(screen.getByText("The changes"), { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(message()));
    expect(session.buildTool).toBe("changes");
  });
});

describe("continuing in Build", () => {
  it("shows the message box and starts nothing", async () => {
    await open(1440, "browse");
    press("j", "KeyJ");
    fireEvent.click(screen.getByRole("button", { name: "Build from this" }));
    expect(session.layout).toBe("build");
    await waitFor(() => expect(document.activeElement).toBe(message()));
    expect(calls.map((c) => c.command).filter((c) => c.startsWith("agent_"))).toEqual([]);
  });
});
