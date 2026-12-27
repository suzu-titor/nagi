// @vitest-environment jsdom
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSession, setWorkspace, setWorkspaces, workspace } from "../../lib/app-state";
import type { ProjectLook } from "../../lib/commands/threads";
import type { ThreadSummary, Workspace } from "../../lib/contracts";
import { call, on } from "../../lib/ipc";
import { defaultSession } from "../../lib/session";
import { MenuHost, ToastHost } from "../../ui";
import { showWorkspace, threadId } from "../conversation";
import { BuildRail } from "./BuildRail";
import type { ShellController } from "./controller";
import { lettersOf } from "./ProjectTile";
import { clearUndo, setProjectScope, setRailGrouped } from "./rail";
import { resolveSnoozePresets } from "./SnoozeMenu";
import { ago, formatSnoozeWake, formatWorkingDuration, parseSearchQuery } from "./threads";

vi.mock("../../lib/ipc", () => {
  class AppError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message);
    }
  }
  return { AppError, call: vi.fn(), on: vi.fn(async () => () => {}) };
});

configure({ asyncUtilTimeout: 5_000 });

const project = (id: string, name: string): Workspace => ({
  id,
  name,
  path: `/p/${id}`,
  trusted: true,
  createdAt: 1,
  lastOpenedAt: 1,
});
const harbour = project("harbour", "Harbour tides");
const lights = project("lights", "Pier lights");

let threads: ThreadSummary[] = [];
let looks: ProjectLook[] = [];
const calls: { command: string; args: Record<string, unknown> }[] = [];
const named = (command: string) => calls.filter((c) => c.command === command).map((c) => c.args);
const heard: Record<string, (payload: unknown) => void> = {};

const now = Date.now();
const add = (id: string, workspaceId: string, title: string, patch: Partial<ThreadSummary> = {}) =>
  threads.push({
    id,
    workspaceId,
    title,
    temporary: false,
    parentThreadId: null,
    parentRunId: null,
    origin: "build",
    createdAt: 1,
    updatedAt: 1,
    state: "done",
    needsAnswer: false,
    helpersActive: 0,
    reviewOpen: false,
    asks: false,
    activeAt: now - threads.length * 60_000,
    pinned: false,
    settled: false,
    archived: false,
    unread: false,
    mode: "build",
    provider: "claude",
    model: null,
    branch: "main",
    helpers: 0,
    snoozedUntil: null,
    wokeAt: null,
    sortOrder: null,
    autoSettle: true,
    workingStartedAt: null,
    draftText: null,
    worktreePath: null,
    pullRequest: null,
    ...patch,
  } as ThreadSummary);

const marks: Record<string, Partial<ThreadSummary>> = {
  pin: { pinned: true, settled: false, archived: false, snoozedUntil: null },
  unpin: { pinned: false },
  settle: { settled: true, pinned: false, snoozedUntil: null, wokeAt: null },
  archive: { archived: true, pinned: false, snoozedUntil: null, wokeAt: null },
  restore: { settled: false, archived: false, snoozedUntil: null, wokeAt: null },
  seen: { unread: false, wokeAt: null },
  unread: { unread: true },
};

const openWorkspace = vi.fn(async (target: Workspace) => {
  setWorkspace(target);
  await showWorkspace();
});
const openSettings = vi.fn();
const shell = {
  actions: { openWorkspace },
  openSettings,
  askNagi: () => {},
  askAfter: async (work: () => Promise<unknown>) => void (await work()),
  askTrust: () => {},
  openFolder: async () => {},
} as unknown as ShellController;

async function open() {
  setWorkspaces([harbour, lights]);
  setWorkspace(harbour);
  setSession(reconcile({ ...defaultSession(), layout: "build" }));
  await showWorkspace();
  render(() => (
    <>
      <BuildRail shell={shell} width={256} />
      <MenuHost />
      <ToastHost />
    </>
  ));
  await waitFor(() => expect(named("rail_load").length).toBeGreaterThan(0));
}

const row = (name: string) => screen.findByRole("button", { name });
const gone = (name: string) =>
  waitFor(() => expect(screen.queryByRole("button", { name })).toBeNull());
const about = (el: HTMLElement) =>
  document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent ?? "";

const openFilterPop = async () => {
  fireEvent.click(screen.getByRole("button", { name: /Projects/ }));
  return screen.findByRole("dialog", { name: "Filter projects and conversations" });
};

const show = async (label: string) => {
  const pop = await openFilterPop();
  fireEvent.click(within(pop).getByRole("button", { name: new RegExp(`^${label}$`) }));
  fireEvent.keyDown(pop, { key: "Escape" });
};

const menuOf = async (title: string, label: string) => {
  fireEvent.contextMenu(await row(title));
  fireEvent.click(await screen.findByRole("menuitem", { name: label }));
};

beforeEach(() => {
  threads = [];
  calls.length = 0;
  openWorkspace.mockClear();
  openSettings.mockClear();
  setRailGrouped(false);
  setProjectScope([]);
  clearUndo();
  looks = [harbour, lights].map((w) => ({
    workspaceId: w.id,
    branch: "main",
    logo: null,
    folded: false,
  }));
  add("sill", "harbour", "Show sill times", {
    helpers: 2,
    model: "opus",
    pullRequest: { number: 42, state: "open", url: "https://example.com/pr/42" },
  });
  add("week", "harbour", "Print the week");
  add("lamps", "lights", "Dim the lamps", { provider: "grok", branch: "dimmer" });
  vi.mocked(on).mockImplementation((async (event: string, hear: (p: unknown) => void) => {
    heard[event] = hear;
    return () => {};
  }) as typeof on);
  vi.mocked(call).mockImplementation((async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "rail_load") return structuredClone({ projects: looks, threads });
    if (command === "thread_list") {
      return structuredClone(threads.filter((t) => t.workspaceId === args.workspaceId));
    }
    if (command === "workspace_list") return structuredClone([harbour, lights]);
    if (command === "thread_find") return args.query === "neap" ? ["lamps"] : [];
    if (command === "thread_mark") {
      Object.assign(
        threads.find((t) => t.id === args.threadId) ?? {},
        marks[(args.mark as string) ?? ""],
      );
    }
    if (command === "thread_snooze") {
      const target = threads.find((t) => t.id === args.threadId);
      if (target) {
        target.snoozedUntil = (args.until as number | null) ?? null;
        target.wokeAt = null;
        if (target.snoozedUntil !== null) {
          target.pinned = false;
          target.settled = false;
        }
      }
    }
    if (command === "thread_reorder") {
      const ids = args.threadIds as string[];
      const pin = args.pin as { threadId: string; pinned: boolean } | null | undefined;
      if (pin) {
        const target = threads.find((t) => t.id === pin.threadId);
        if (target) target.pinned = pin.pinned;
      }
      ids.forEach((id, i) => {
        const target = threads.find((t) => t.id === id);
        if (target) target.sortOrder = i * 100;
      });
    }
    if (command === "thread_set_auto_settle") {
      const target = threads.find((t) => t.id === args.threadId);
      if (target) target.autoSettle = Boolean(args.enabled);
    }
    if (command === "thread_set_origin") {
      const thread = threads.find((t) => t.id === args.threadId) as ThreadSummary;
      return { ...Object.assign(thread, { origin: args.origin }) };
    }
    if (command === "thread_delete") {
      threads = threads.filter((t) => t.id !== args.threadId);
    }
    if (command === "thread_open") {
      const thread = threads.find((t) => t.id === args.threadId);
      return {
        thread,
        draft: { text: "", attachments: [], left: [] },
        runs: [],
        helpers: [],
        broughtFrom: null,
        copiedFrom: null,
      };
    }
    if (command === "project_set_settings") {
      const look = looks.find((l) => l.workspaceId === args.workspaceId);
      if (look && args.defaults) Object.assign(look, args.defaults);
    }
    if (command === "project_create") {
      return project("created", String(args.name ?? "created"));
    }
    if (command === "project_clone") {
      return project("cloned", String(args.name ?? "cloned"));
    }
    return null;
  }) as typeof call);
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
  clearUndo();
  vi.unstubAllGlobals();
});

describe("flat Build thread list", () => {
  it("shows 3-line rows with project, status, branch, helpers, PR mark, and Working shelf", async () => {
    Object.assign(threads[1] ?? {}, { state: "running", workingStartedAt: Date.now() - 12_000 });
    Object.assign(threads[2] ?? {}, { state: "waiting", needsAnswer: true });
    await open();
    const sill = await row("Show sill times");
    expect(about(sill)).toContain("Harbour tides");
    expect(about(sill)).toContain("Branch main");
    expect(about(sill)).toContain("2 helpers");
    expect(about(sill)).toContain("Pull request #42");
    expect(sill.textContent).toContain("#42");

    // Approval stays in Active list (never hidden in Working shelf).
    const activeList = screen.getByRole("list", { name: "Active conversations" });
    expect(within(activeList).getByRole("button", { name: "Dim the lamps" }).textContent).toContain(
      "Approval",
    );

    // Background working thread sits in the folded Working shelf with live duration.
    fireEvent.click(screen.getByRole("button", { name: /^Working/ }));
    const workingList = screen.getByRole("list", { name: "Working conversations" });
    expect(
      within(workingList).getByRole("button", { name: "Print the week" }).textContent,
    ).toContain("Working");
  });

  it("marks unread rows bold with Done status and switches projects on click", async () => {
    Object.assign(threads[2] ?? {}, { unread: true });
    await open();
    const lamps = await row("Dim the lamps");
    expect(lamps.closest("li")?.hasAttribute("data-unread")).toBe(true);
    expect(lamps.textContent).toContain("Done");
    fireEvent.click(lamps);
    await waitFor(() => expect(threadId()).toBe("lamps"));
    expect(workspace()?.id).toBe("lights");
    expect((await row("Dim the lamps")).getAttribute("aria-current")).toBe("page");
  });

  it("shows unsent draft threads at the top with a discard button", async () => {
    add("draft-1", "harbour", "New conversation", {
      state: null,
      draftText: "Refactor the harbour parser",
    });
    await open();
    const drafts = screen.getByRole("list", { name: "Unsent drafts" });
    expect(within(drafts).getByText("Refactor the harbour parser")).toBeTruthy();
    fireEvent.click(within(drafts).getByRole("button", { name: "Discard draft New conversation" }));
    await waitFor(() => expect(named("thread_delete")).toContainEqual({ threadId: "draft-1" }));
  });

  it("renders Settings button and ModeSwitch in the sidebar footer", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("radio", { name: "Build" })).toBeTruthy();
  });
});

describe("project filter and grouped mode", () => {
  it("filters by one project or multiple with Shift+click, and toggles grouped mode", async () => {
    await open();
    await row("Dim the lamps");
    const pop = await openFilterPop();
    fireEvent.click(within(pop).getByRole("button", { name: "Harbour tides" }));
    await gone("Dim the lamps");
    expect(screen.getByRole("button", { name: "Show sill times" })).toBeTruthy();

    // Shift+click adds second project back.
    const pop2 = await openFilterPop();
    fireEvent.click(within(pop2).getByRole("button", { name: "Pier lights" }), { shiftKey: true });
    expect(await row("Dim the lamps")).toBeTruthy();

    // Toggle Group by project.
    fireEvent.click(within(pop2).getByRole("button", { name: "Group by project" }));
    expect(
      await screen.findByRole("list", { name: "Conversations in Harbour tides" }),
    ).toBeTruthy();
    expect(screen.getByRole("list", { name: "Conversations in Pier lights" })).toBeTruthy();
  });

  it("folds a project in grouped mode and remembers it", async () => {
    setRailGrouped(true);
    Object.assign(threads[2] ?? {}, { asks: true });
    await open();
    await row("Dim the lamps");
    fireEvent.click(screen.getByRole("button", { name: "Pier lights" }));
    await gone("Dim the lamps");
    expect(named("project_fold")).toEqual([{ workspaceId: "lights", folded: true }]);
    const heading = screen.getByRole("button", { name: "Pier lights" });
    expect(heading.getAttribute("aria-expanded")).toBe("false");
    expect(heading.textContent).toContain("1 waiting for you");
  });

  it("opens Project settings from the filter popover and saves defaults", async () => {
    await open();
    const pop = await openFilterPop();
    fireEvent.click(within(pop).getByRole("button", { name: "Settings for Harbour tides" }));
    const dialog = await screen.findByRole("dialog", { name: "Harbour tides settings" });
    fireEvent.change(within(dialog).getByLabelText("Default work place"), {
      target: { value: "worktree" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(named("project_set_settings")).toContainEqual({
        workspaceId: "harbour",
        defaults: {
          defaultPlace: "worktree",
          defaultProvider: null,
          defaultModel: null,
          defaultPermission: null,
        },
      }),
    );
  });

  it("shows letters for project tiles without a picture", () => {
    expect(lettersOf("Harbour tides")).toBe("HT");
    expect(lettersOf("nagi")).toBe("NA");
  });
});

describe("snooze, settle, pin, and Ctrl+Z undo", () => {
  it("moves a settled conversation to Settled shelf and restores it", async () => {
    await open();
    await menuOf("Print the week", "Settle");
    await gone("Print the week");
    expect(named("thread_mark")).toContainEqual({ threadId: "week", mark: "settle" });
    fireEvent.click(screen.getByRole("button", { name: /^Settled/ }));
    const settled = screen.getByRole("list", { name: "Settled conversations" });
    expect(within(settled).getByRole("button", { name: "Print the week" })).toBeTruthy();
    fireEvent.click(within(settled).getByRole("button", { name: "Restore Print the week" }));
    await waitFor(() =>
      expect(screen.queryByRole("list", { name: "Settled conversations" })).toBeNull(),
    );
    expect(await row("Print the week")).toBeTruthy();
  });

  it("snoozes a conversation, lists it under Snoozed, and wakes it", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Snooze Print the week" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Indefinitely" }));
    await gone("Print the week");
    expect(named("thread_snooze")).toContainEqual({ threadId: "week", until: -1 });
    fireEvent.click(screen.getByRole("button", { name: /^Snoozed/ }));
    const snoozed = screen.getByRole("list", { name: "Snoozed conversations" });
    expect(within(snoozed).getByRole("button", { name: "Print the week" })).toBeTruthy();
    fireEvent.click(within(snoozed).getByRole("button", { name: "Wake Print the week" }));
    await waitFor(() =>
      expect(named("thread_snooze")).toContainEqual({ threadId: "week", until: null }),
    );
    expect(await row("Print the week")).toBeTruthy();
  });

  it("undoes settle and pin with Ctrl+Z only when nothing editable has focus", async () => {
    await open();
    await menuOf("Print the week", "Settle");
    await gone("Print the week");

    // While search input has focus, Ctrl+Z does NOT trigger rail undo.
    const search = screen.getByLabelText("Search conversations");
    search.focus();
    fireEvent.keyDown(search, { key: "z", ctrlKey: true });
    expect(screen.queryByRole("button", { name: "Print the week" })).toBeNull();

    // When focus moves back to a list row, Ctrl+Z restores it.
    const sill = await row("Show sill times");
    sill.focus();
    fireEvent.keyDown(sill, { key: "z", ctrlKey: true });
    expect(await row("Print the week")).toBeTruthy();

    // Pinning also supports Ctrl+Z undo.
    await menuOf("Print the week", "Pin");
    await waitFor(() =>
      expect(screen.getByRole("list", { name: "Pinned conversations" })).toBeTruthy(),
    );
    sill.focus();
    fireEvent.keyDown(sill, { key: "z", ctrlKey: true });
    await waitFor(() =>
      expect(screen.queryByRole("list", { name: "Pinned conversations" })).toBeNull(),
    );
  });

  it("toggles per-thread automatic settling from the row menu", async () => {
    await open();
    fireEvent.contextMenu(await row("Print the week"));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Auto-settle when quiet" }));
    await waitFor(() =>
      expect(named("thread_set_auto_settle")).toContainEqual({
        threadId: "week",
        enabled: false,
      }),
    );
  });

  it("puts nothing away while it works or waits for a decision", async () => {
    Object.assign(threads[1] ?? {}, { state: "running" });
    await open();
    fireEvent.click(screen.getByRole("button", { name: /^Working/ }));
    await menuOf("Print the week", "Settle");
    expect(await screen.findByText("Stop the reply first.")).toBeTruthy();
    expect(named("thread_mark")).toEqual([]);
  });
});

describe("multi-select and search", () => {
  it("selects multiple rows with Ctrl+Click and settles them together", async () => {
    await open();
    const sill = await row("Show sill times");
    const week = await row("Print the week");
    fireEvent.click(sill, { ctrlKey: true });
    fireEvent.click(week, { ctrlKey: true });
    const bulk = await screen.findByRole("toolbar", { name: "Selected conversations" });
    expect(bulk.textContent).toContain("2 selected");
    fireEvent.click(within(bulk).getByRole("button", { name: "Settle selected" }));
    await waitFor(() => expect(named("thread_mark")).toHaveLength(2));
    expect(named("thread_mark")).toContainEqual({ threadId: "sill", mark: "settle" });
    expect(named("thread_mark")).toContainEqual({ threadId: "week", mark: "settle" });
  });

  it("searches by exact phrase, branch, provider, and written content", async () => {
    await open();
    const field = screen.getByLabelText("Search conversations");
    fireEvent.input(field, { target: { value: '"sill times"' } });
    expect(await row("Show sill times")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Dim the lamps" })).toBeNull();

    fireEvent.input(field, { target: { value: "dimmer" } });
    expect(await row("Dim the lamps")).toBeTruthy();

    fireEvent.input(field, { target: { value: "neap" } });
    expect(await row("Dim the lamps")).toBeTruthy();
    expect(named("thread_find")).toContainEqual({ query: "neap" });

    fireEvent.keyDown(field, { key: "Escape" });
    expect((field as HTMLInputElement).value).toBe("");
  });

  it("finds archived conversations by searching and in the Archived filter", async () => {
    Object.assign(threads[1] ?? {}, { archived: true });
    await open();
    await row("Show sill times");
    expect(screen.queryByRole("button", { name: "Print the week" })).toBeNull();
    fireEvent.input(screen.getByLabelText("Search conversations"), { target: { value: "week" } });
    const list = await screen.findByRole("list", { name: "Archived conversations" });
    expect(within(list).getByRole("button", { name: "Print the week" })).toBeTruthy();
    fireEvent.input(screen.getByLabelText("Search conversations"), { target: { value: "" } });
    await show("Archived");
    expect(await screen.findByRole("list", { name: "Archived conversations" })).toBeTruthy();
  });
});

describe("keyboard, origins, and formatting helpers", () => {
  it("walks over rows with arrow keys, renames with F2, and keeps one Tab stop", async () => {
    await open();
    const sill = await row("Show sill times");
    const nav = screen.getByRole("navigation", { name: "Conversations" });
    expect(nav.querySelectorAll('[data-nav][tabindex="0"]')).toHaveLength(1);
    sill.focus();
    fireEvent.keyDown(sill, { key: "ArrowDown" });
    expect((document.activeElement as HTMLElement).dataset.thread).toBe("week");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "F2" });
    const field = await screen.findByLabelText("Conversation name");
    fireEvent.input(field, { target: { value: "Print a month" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(named("thread_rename")).toEqual([{ threadId: "week", title: "Print a month" }]),
    );
  });

  it("never hides a conversation that needs the person from another mode", async () => {
    add("page", "harbour", "About a page", { origin: "browse", mode: "ask", asks: true });
    await open();
    const other = await row("About a page");
    expect(within(other).getByTitle("From Browse")).toBeTruthy();
  });

  it("formats ages, durations, snooze labels, and search queries cleanly", () => {
    const at = 1_000_000_000_000;
    expect(ago(at, at + 20_000).short).toBe("now");
    expect(ago(at, at + 5 * 60_000)).toEqual({ short: "5m", long: "5 minutes ago" });
    expect(ago(at, at + 60 * 60_000).long).toBe("1 hour ago");
    expect(ago(at, at + 15 * 86_400_000).short).toBe("2w");
    expect(formatWorkingDuration(at, at + 14_000)).toBe("14s");
    expect(formatWorkingDuration(at, at + 125_000)).toBe("2m 5s");
    expect(formatSnoozeWake(-1, at)).toBe("Indefinitely");
    expect(formatSnoozeWake(at + 45 * 60_000, at)).toBe("In 45m");
    expect(parseSearchQuery('"exact phrase" hello world')).toEqual({
      phrases: ["exact phrase"],
      words: ["hello", "world"],
    });
    const presets = resolveSnoozePresets(new Date("2026-12-27T10:00:00"));
    expect(presets.map((p) => p.id)).toContain("1h");
    expect(presets.map((p) => p.id)).toContain("tonight");
    expect(presets.map((p) => p.id)).toContain("indefinite");
  });

  it("validates Add project clone URLs and rejects unsafe schemes", async () => {
    await open();
    const pop = await openFilterPop();
    fireEvent.click(within(pop).getByRole("button", { name: "Add project…" }));
    const dialog = await screen.findByRole("dialog", { name: "Add project" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Clone from Git URL/ }));
    const cloneDialog = await screen.findByRole("dialog", { name: "Clone repository" });
    fireEvent.input(within(cloneDialog).getByLabelText("Git address"), {
      target: { value: "file:///C:/unsafe/repo" },
    });
    fireEvent.input(within(cloneDialog).getByLabelText("Location"), {
      target: { value: "C:\\Projects" },
    });
    fireEvent.click(within(cloneDialog).getByRole("button", { name: "Clone in background" }));
    expect(await within(cloneDialog).findByRole("alert")).toBeTruthy();
    expect(named("project_clone")).toEqual([]);

    fireEvent.input(within(cloneDialog).getByLabelText("Git address"), {
      target: { value: "https://github.com/example/demo.git" },
    });
    fireEvent.click(within(cloneDialog).getByRole("button", { name: "Clone in background" }));
    await waitFor(() =>
      expect(named("project_clone")).toContainEqual({
        url: "https://github.com/example/demo.git",
        parentPath: "C:\\Projects",
        name: null,
      }),
    );
  });

  it("shows a hover card with full details on pointer hover", async () => {
    vi.useFakeTimers();
    try {
      await open();
      const sill = await row("Show sill times");
      fireEvent.pointerEnter(sill.closest("li") as HTMLElement);
      vi.advanceTimersByTime(500);
      const tooltip = await screen.findByRole("tooltip");
      expect(tooltip.textContent).toContain("Show sill times");
      expect(tooltip.textContent).toContain("Harbour tides");
      expect(tooltip.textContent).toContain("Pull request #42");
      fireEvent.pointerLeave(sill.closest("li") as HTMLElement);
      expect(screen.queryByRole("tooltip")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
