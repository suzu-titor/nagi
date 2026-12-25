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
import type { ShellActions, ShellPanes } from "./types";

const calls = vi.hoisted(() => [] as { command: string; args: unknown }[]);

vi.mock("../../lib/ipc", () => ({
  call: vi.fn(async (command: string, args?: { workspaceId?: string }) => {
    calls.push({ command, args });
    if (command === "thread_list")
      return threads.filter((t) => t.workspaceId === args?.workspaceId);
    if (command === "rail_load") return { projects: looks, threads };
    if (command === "git_status") return { repository: true, branch: "main", files: [] };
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

const tool = (name: string) =>
  within(screen.getByRole("toolbar", { name: "Tools" })).getByRole("button", { name });
const message = () => screen.getByLabelText("Message") as HTMLTextAreaElement;
/** Whether a person can see it: nothing above it is hidden. */
const visible = (el: HTMLElement) => !el.closest("[hidden]");
const press = (key: string, code: string, on: Element = document.body) =>
  fireEvent.keyDown(on, { key, code, ctrlKey: true });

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
  it("lists the conversations of every project under its own name", async () => {
    await open(1440);
    const list = screen.getByRole("list", { name: "Conversations in Harbour tides" });
    expect(await within(list).findByRole("button", { name: "Show sill times" })).toBeTruthy();
    expect(within(list).getByRole("button", { name: "Print the week" })).toBeTruthy();
    const other = screen.getByRole("list", { name: "Conversations in Pier lights" });
    expect(within(other).getByRole("button", { name: "Dim the lamps" })).toBeTruthy();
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

describe("tools beside the conversation", () => {
  it("opens a tool on the first press and closes it on the second", async () => {
    await open(1440);
    fireEvent.click(tool("Changes"));
    expect(visible(screen.getByText("The changes"))).toBe(true);
    expect(visible(message())).toBe(true);
    fireEvent.click(tool("Changes"));
    expect(visible(screen.getByText("The changes"))).toBe(false);
  });

  it("keeps the terminal running while another tool is open", async () => {
    await open(1440);
    fireEvent.click(tool("Terminal"));
    const terminal = screen.getByText("The terminal");
    fireEvent.click(tool("Changes"));
    expect(visible(terminal)).toBe(false);
    fireEvent.click(tool("Terminal"));
    expect(screen.getByText("The terminal")).toBe(terminal);
  });

  it("puts files beside the editor only when there is room for both", async () => {
    await open(1920);
    fireEvent.click(tool("Files"));
    expect(visible(screen.getByText("The files"))).toBe(true);
    expect(visible(screen.getByText("The editor"))).toBe(true);
    cleanup();
    await open(1440);
    fireEvent.click(tool("Files"));
    expect(visible(screen.getByText("The files"))).toBe(true);
    expect(screen.queryByText("The editor")).toBeNull();
  });

  it("shows one button for the tools when their names would not fit", async () => {
    await open(850);
    fireEvent.click(screen.getByRole("button", { name: "Tools" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Changes" }));
    expect(screen.queryByRole("toolbar", { name: "Tools" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Changes" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Terminal" }));
    expect(visible(screen.getByText("The terminal"))).toBe(true);
  });

  it("takes the whole window when narrow, and gives the message back afterwards", async () => {
    await open(1024);
    fireEvent.input(message(), { target: { value: "half a thought" } });
    fireEvent.click(tool("Changes"));
    expect(visible(screen.getByText("The changes"))).toBe(true);
    expect(visible(message())).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Back to conversation" }));
    expect(visible(message())).toBe(true);
    expect(message().value).toBe("half a thought");
    expect(session.buildTool).toBeNull();
  });
});

describe("keys", () => {
  it("Escape in a wide window leaves the tool open and returns to the message", async () => {
    await open(1440);
    fireEvent.click(tool("Changes"));
    fireEvent.keyDown(screen.getByText("The changes"), { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(message()));
    expect(session.buildTool).toBe("changes");
  });

  it("Escape on the tool's own button also returns to the message", async () => {
    await open(1440);
    fireEvent.click(tool("Changes"));
    fireEvent.keyDown(tool("Changes"), { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(message()));
  });

  it("Escape in a narrow window closes the tool and returns to the message", async () => {
    await open(1024);
    fireEvent.click(tool("Changes"));
    fireEvent.keyDown(screen.getByText("The changes"), { key: "Escape" });
    expect(session.buildTool).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(message()));
  });

  it("Ctrl+J in Build goes to the message box", async () => {
    await open(1440);
    press("j", "KeyJ");
    await waitFor(() => expect(document.activeElement).toBe(message()));
    expect(session.panels.build.rightPanel).toBeNull();
  });

  it("Ctrl+J while browsing opens Ask Nagi, and Escape returns to the page", async () => {
    await open(1440, "browse");
    press("j", "KeyJ");
    await waitFor(() => expect(document.activeElement).toBe(message()));
    expect(screen.getByRole("complementary", { name: "Ask Nagi" })).toBeTruthy();
    fireEvent.keyDown(message(), { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Ask Nagi" })).toBeNull();
    expect(calls).toContainEqual({ command: "browser_focus", args: { id: "tab" } });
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
