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
import { session, setSession, setWorkspace, setWorkspaces, workspace } from "../../lib/app-state";
import type { ProjectLook } from "../../lib/commands/threads";
import type { ThreadSummary, Workspace } from "../../lib/contracts";
import { call, on } from "../../lib/ipc";
import { defaultSession } from "../../lib/session";
import { MenuHost, ToastHost } from "../../ui";
import { showWorkspace, threadId } from "../conversation";
import { BuildRail } from "./BuildRail";
import type { ShellController } from "./controller";
import { lettersOf } from "./ProjectTile";
import { ago } from "./threads";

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
  ...{ id, name, path: `/p/${id}`, trusted: true, createdAt: 1, lastOpenedAt: 1 },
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
    ...{ id, workspaceId, title, temporary: false, parentThreadId: null, parentRunId: null },
    ...{
      origin: "build",
      createdAt: 1,
      updatedAt: 1,
      state: "done",
      needsAnswer: false,
      helpersActive: 0,
    },
    ...{ reviewOpen: false, asks: false, activeAt: now - threads.length * 60_000 },
    ...{ pinned: false, settled: false, archived: false, unread: false, mode: "build" },
    ...{ provider: "claude", model: null, branch: "main", helpers: 0 },
    ...patch,
  } as ThreadSummary);

/** The core's side of a mark. */
const marks: Record<string, Partial<ThreadSummary>> = {
  pin: { pinned: true },
  settle: { settled: true },
  archive: { archived: true },
  restore: { settled: false, archived: false },
  seen: { unread: false },
  unread: { unread: true },
};

const openWorkspace = vi.fn(async (target: Workspace) => {
  setWorkspace(target);
  await showWorkspace();
});
const shell = {
  actions: { openWorkspace },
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
      <BuildRail shell={shell} width={246} />
      <MenuHost />
      <ToastHost />
    </>
  ));
  if (threads[0]) await screen.findAllByRole("button", { name: /Conversation|project/i });
}
const row = (name: string) => screen.findByRole("button", { name });
const gone = (name: string) =>
  waitFor(() => expect(screen.queryByRole("button", { name })).toBeNull());
const about = (el: HTMLElement) =>
  document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent ?? "";
const show = async (label: string) => {
  fireEvent.click(screen.getByRole("button", { name: /^Show:/ }));
  fireEvent.click(await screen.findByRole("menuitemradio", { name: label }));
};
const menuOf = async (title: string, label: string) => {
  fireEvent.contextMenu(await row(title));
  fireEvent.click(await screen.findByRole("menuitem", { name: label }));
};

beforeEach(() => {
  threads = [];
  calls.length = 0;
  openWorkspace.mockClear();
  looks = [harbour, lights].map((w) => ({
    ...{ workspaceId: w.id, branch: "main", logo: null, folded: false },
  }));
  add("sill", "harbour", "Show sill times", { helpers: 2, model: "opus" });
  add("week", "harbour", "Print the week");
  add("lamps", "lights", "Dim the lamps", { provider: "grok", branch: "dimmer" });
  vi.mocked(on).mockImplementation((async (event: string, hear: (p: unknown) => void) => {
    heard[event] = hear;
    return () => {};
  }) as typeof on);
  vi.mocked(call).mockImplementation((async (command: string, args: Record<string, string>) => {
    calls.push({ command, args });
    if (command === "rail_load") return structuredClone({ projects: looks, threads });
    if (command === "thread_list") {
      return structuredClone(threads.filter((t) => t.workspaceId === args.workspaceId));
    }
    if (command === "thread_find") return args.query === "neap" ? ["lamps"] : [];
    if (command === "thread_mark") {
      Object.assign(threads.find((t) => t.id === args.threadId) ?? {}, marks[args.mark ?? ""]);
    }
    if (command === "thread_set_origin") {
      const thread = threads.find((t) => t.id === args.threadId) as ThreadSummary;
      return { ...Object.assign(thread, { origin: args.origin }) };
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
    return null;
  }) as typeof call);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("projects in the rail", () => {
  it("shows every project with its branch, conversations and how many work", async () => {
    Object.assign(threads[1] ?? {}, { state: "running" });
    Object.assign(threads[2] ?? {}, { state: "waiting", needsAnswer: true });
    await open();
    expect(about(await row("Show sill times"))).toBe(
      "Finished, Claude, opus, Branch main, 2 helpers, just now",
    );
    expect(about(await row("Dim the lamps"))).toContain("Needs permission, Grok, Branch dimmer");
    const heading = screen.getByRole("button", { name: "Harbour tides" });
    expect(heading.textContent).toContain("main");
    expect(heading.textContent).toContain("1 working");
    expect(named("rail_load").length).toBeGreaterThan(0);
  });

  it("folds a project, remembers that, and still says that something in it waits", async () => {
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

  it("goes to the other project to open one of its conversations", async () => {
    await open();
    fireEvent.click(await row("Dim the lamps"));
    await waitFor(() => expect(threadId()).toBe("lamps"));
    expect(workspace()?.id).toBe("lights");
    expect((await row("Dim the lamps")).getAttribute("aria-current")).toBe("page");
  });

  it("keeps the order of projects when another one is opened", async () => {
    await open();
    await row("Dim the lamps");
    const names = () =>
      screen.getAllByRole("button", { name: /^(Harbour tides|Pier lights)$/ }).map((b) => b.title);
    const before = names();
    looks.reverse();
    fireEvent.click(await row("Dim the lamps"));
    await waitFor(() => expect(threadId()).toBe("lamps"));
    expect(names()).toEqual(before);
  });

  it("shows a chosen picture, and letters without one", async () => {
    Object.assign(looks[0] ?? {}, { logo: "data:image/png;base64,AAAA" });
    await open();
    await row("Show sill times");
    const heading = screen.getByRole("button", { name: "Harbour tides" });
    await waitFor(() => expect(heading.querySelector("img")?.src).toContain("AAAA"));
    expect(screen.getByRole("button", { name: "Pier lights" }).textContent).toContain("PL");
    expect(lettersOf("nagi")).toBe("NA");
  });

  it("starts with the first few of many, and shows the rest on request", async () => {
    for (let i = 1; i < 14; i++) add(`more-${i}`, "harbour", `Older ${i}`);
    Object.assign(threads.at(-1) ?? {}, { unread: true });
    await open();
    await row("Older 6");
    expect(screen.queryByRole("button", { name: "Older 9" })).toBeNull();
    // What is new to the person is never left out.
    expect(screen.getByRole("button", { name: "Older 13" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show 6 more" }));
    expect(await row("Older 9")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    await gone("Older 9");
  });
});

describe("settling and archiving", () => {
  it("moves a settled conversation to a section of its own, and brings it back", async () => {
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
    const here = screen.getByRole("list", { name: "Conversations in Harbour tides" });
    expect(within(here).getByRole("button", { name: "Print the week" })).toBeTruthy();
  });

  it("offers to undo right away", async () => {
    await open();
    await menuOf("Print the week", "Archive");
    await gone("Print the week");
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await row("Print the week")).toBeTruthy();
  });

  it("finds an archived conversation by searching and in its own view", async () => {
    Object.assign(threads[1] ?? {}, { archived: true });
    await open();
    await row("Show sill times");
    expect(screen.queryByRole("button", { name: "Print the week" })).toBeNull();
    fireEvent.input(screen.getByLabelText("Search conversations"), { target: { value: "week" } });
    const list = await screen.findByRole("list", { name: "Archived conversations" });
    expect(within(list).getByRole("button", { name: "Print the week" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show sill times" })).toBeNull();
    fireEvent.input(screen.getByLabelText("Search conversations"), { target: { value: "" } });
    await show("Archived");
    expect(await screen.findByRole("list", { name: "Archived conversations" })).toBeTruthy();
  });

  it("puts nothing away while it works or waits for a decision", async () => {
    Object.assign(threads[1] ?? {}, { state: "running" });
    await open();
    await menuOf("Print the week", "Settle");
    expect(await screen.findByText("Stop the reply first.")).toBeTruthy();
    expect(named("thread_mark")).toEqual([]);
  });
});

describe("finding a conversation", () => {
  it("filters by what needs the person, works or is unread, and says when nothing does", async () => {
    Object.assign(threads[1] ?? {}, { asks: true });
    Object.assign(threads[2] ?? {}, { unread: true });
    await open();
    await row("Show sill times");
    await show("Needs you");
    await gone("Show sill times");
    expect(screen.getByRole("button", { name: "Print the week" })).toBeTruthy();
    await show("Unread");
    await gone("Print the week");
    expect(screen.getByRole("button", { name: "Dim the lamps" })).toBeTruthy();
    await show("Working");
    expect(await screen.findByText("Nothing is working right now.")).toBeTruthy();
  });

  it("searches titles, projects, branches and who answered, in folded projects too", async () => {
    Object.assign(looks[1] ?? {}, { folded: true });
    await open();
    await row("Show sill times");
    const field = screen.getByLabelText("Search conversations");
    for (const words of ["lamp", "pier dim", "dimmer", "grok"]) {
      fireEvent.input(field, { target: { value: words } });
      expect(await row("Dim the lamps")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Show sill times" })).toBeNull();
    }
    fireEvent.keyDown(field, { key: "Escape" });
    await gone("Dim the lamps");
  });

  it("finds a conversation by what was written in it", async () => {
    await open();
    await row("Show sill times");
    fireEvent.input(screen.getByLabelText("Search conversations"), {
      target: { value: "neap" },
    });
    expect(await row("Dim the lamps")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show sill times" })).toBeNull();
    expect(named("thread_find")).toEqual([{ query: "neap" }]);
  });

  it("puts favorites first", async () => {
    await open();
    await menuOf("Print the week", "Favorite");
    const list = screen.getByRole("list", { name: "Conversations in Harbour tides" });
    await waitFor(() =>
      expect(within(list).getAllByRole("button", { name: /^(Print|Show)/ })[0]?.title).toBe(
        "Print the week",
      ),
    );
  });
});

describe("conversations from other modes", () => {
  beforeEach(() => {
    add("page", "harbour", "About a page", { origin: "browse", mode: "ask" });
    add("cited", "harbour", "What the sources say", { origin: "research", mode: "ask" });
    add("old", "lights", "From before", { origin: null, mode: "ask" });
  });

  it("shows what is from Build, and what nobody has filed yet in a group of its own", async () => {
    await open();
    await row("Show sill times");
    expect(screen.queryByRole("button", { name: "About a page" })).toBeNull();
    expect(screen.queryByRole("button", { name: "What the sources say" })).toBeNull();
    const earlier = screen.getByRole("list", { name: "Earlier conversations" });
    expect(within(earlier).getAllByRole("button", { name: "From before" })).toHaveLength(1);
    const last = [...document.querySelectorAll("[data-thread]")].at(-1);
    expect(last).toBe(within(earlier).getByRole("button", { name: "From before" }));
  });

  it("has all of them under All, each with the sign of where it is from", async () => {
    await open();
    await show("All");
    const other = await row("About a page");
    expect(within(other).getByTitle("From Browse")).toBeTruthy();
    expect(about(other)).toContain("From Browse");
    expect(within(await row("What the sources say")).getByTitle("From Research")).toBeTruthy();
    expect((await row("Show sill times")).querySelector(".tk-mark")).toBeNull();
    await show("Browse");
    await gone("Show sill times");
    expect(screen.getByRole("button", { name: "About a page" })).toBeTruthy();
    expect(session.talks.build.filter).toBe("browse");
  });

  it("offers two short groups in one menu", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Show: This mode" }));
    const menu = await screen.findByRole("menu", { name: "Show" });
    expect(within(menu).getAllByRole("menuitemradio")).toHaveLength(11);
    expect(menu.querySelectorAll("[role=separator], hr")).toHaveLength(1);
  });

  it("searches everywhere, and says where each hit is from", async () => {
    await open();
    await row("Show sill times");
    const field = screen.getByLabelText("Search conversations");
    fireEvent.input(field, { target: { value: "s" } });
    expect(within(await row("What the sources say")).getByTitle("From Research")).toBeTruthy();
    expect(within(await row("Show sill times")).getByTitle("From Build")).toBeTruthy();
  });

  it("never hides what needs the person, wherever it is from", async () => {
    Object.assign(threads.find((t) => t.id === "page") ?? {}, { asks: true });
    await open();
    expect(within(await row("About a page")).getByTitle("From Browse")).toBeTruthy();
    const mode = screen.getByRole("radio", { name: /^Browse/ });
    expect(mode.getAttribute("aria-label") ?? mode.textContent).toContain("Needs you");
    await show("Needs you");
    await gone("Show sill times");
    expect(screen.getByRole("button", { name: "About a page" })).toBeTruthy();
  });

  it("files an earlier one when asked, and takes that back", async () => {
    await open();
    await menuOf("From before", "File under…");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Research" }));
    await screen.findByText("Filed under Research");
    expect(named("thread_set_origin")).toEqual([{ threadId: "old", origin: "research" }]);
    await gone("From before");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(await row("From before")).toBeTruthy();
    expect(named("thread_set_origin").at(-1)).toEqual({ threadId: "old", origin: null });
  });
});

describe("the keyboard in the rail", () => {
  it("walks over projects and conversations with one stop for Tab", async () => {
    await open();
    await row("Show sill times");
    const nav = screen.getByRole("navigation", { name: "Conversations" });
    const reachable = () => nav.querySelectorAll('[data-nav][tabindex="0"]').length;
    expect(reachable()).toBe(1);
    const first = screen.getByRole("button", { name: "Harbour tides" });
    first.focus();
    const seen = ["Show sill times", "Print the week"].map((title) => {
      fireEvent.keyDown(document.activeElement as Element, { key: "ArrowDown" });
      return (document.activeElement as HTMLElement).title === title;
    });
    expect(seen).toEqual([true, true]);
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Pier lights" }));
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowLeft" });
    await gone("Dim the lamps");
    fireEvent.keyDown(document.activeElement as Element, { key: "Home" });
    expect(document.activeElement).toBe(first);
    expect(reachable()).toBe(1);
  });

  it("renames with F2", async () => {
    await open();
    const target = await row("Print the week");
    target.focus();
    fireEvent.keyDown(target, { key: "F2" });
    const field = await screen.findByLabelText("Conversation name");
    fireEvent.input(field, { target: { value: "Print a month" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(named("thread_rename")).toEqual([{ threadId: "week", title: "Print a month" }]),
    );
  });
});

describe("staying up to date", () => {
  it("reads the list again when anything changes in any project", async () => {
    await open();
    await row("Dim the lamps");
    Object.assign(threads[2] ?? {}, { unread: true });
    heard["thread:changed"]?.({ workspaceId: "lights", threadId: "lamps" });
    await waitFor(async () => expect(about(await row("Dim the lamps"))).toContain("Not read yet"));
  });

  it("says how long ago in short, and in words for who listens", () => {
    const at = 1_000_000_000_000;
    expect(ago(at, at + 20_000).short).toBe("now");
    expect(ago(at, at + 5 * 60_000)).toEqual({ short: "5m", long: "5 minutes ago" });
    expect(ago(at, at + 60 * 60_000).long).toBe("1 hour ago");
    expect(ago(at, at + 15 * 86_400_000).short).toBe("2w");
  });
});
