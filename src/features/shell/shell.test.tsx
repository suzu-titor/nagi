// @vitest-environment jsdom
/** The whole shell: what starts by itself, where the keyboard goes and what lists say. */
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { createEffect, createRoot, on } from "solid-js";
import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  openWorkspace,
  previewTabId,
  setSession,
  setTabs,
  setWorkspace,
  setWorkspaces,
  workspace,
} from "../../lib/app-state";
import type {
  AgentRun,
  SessionState,
  ThreadContent,
  ThreadSummary,
  Workspace,
} from "../../lib/contracts";
import { call, on as listen } from "../../lib/ipc";
import { defaultSession } from "../../lib/session";
import { MenuHost } from "../../ui";
import { endPreview, previewFrom, previewRun, ReviewPane } from "../build";
import { setCommand, startPreview, status } from "../build/preview-state";
import { projectChanged } from "../build/review-state";
import {
  attachConversationEvents,
  draft,
  newThread,
  openThread,
  patchDraft,
  runs,
  setConversation,
  showWorkspace,
  takeFocus,
} from "../conversation/state";
import { setTrusted } from "./data";
import { Shell } from "./Shell";
import { holdReason, needsYou, threadState } from "./threads";
import type { ShellActions, ShellPanes } from "./types";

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

// The whole suite runs at once, and a slow computer needs longer than a second.
configure({ asyncUtilTimeout: 5_000 });

type Args = Record<string, unknown> & { id: string; threadId: string; workspaceId: string };
const calls: { command: string; args: Args }[] = [];
let answer: Record<string, (args: Args) => unknown> = {};
const named = (command: string) => calls.filter((c) => c.command === command).map((c) => c.args);

const project = (id: string): Workspace => ({
  ...{ id, name: id, path: `/p/${id}`, trusted: true, createdAt: 1, lastOpenedAt: 1 },
});
const summary = (patch: Partial<ThreadSummary>) =>
  ({
    ...{ id: "t1", workspaceId: "w1", title: "Tide tables", origin: "build", state: null },
    ...{ reviewOpen: false, needsAnswer: false, helpersActive: 0, activeAt: 1 },
    ...patch,
  }) as ThreadSummary;
/** Everything the rail asks for, with these conversations. */
const railOf = (threads: ThreadSummary[]) => ({
  projects: ["w1", "w2"].map((workspaceId) => ({
    ...{ workspaceId, branch: "main", logo: null, folded: false },
  })),
  threads,
});
const run = (patch: Partial<AgentRun> = {}) =>
  ({
    ...{ id: "r1", threadId: "t1", workspaceId: "w1", mode: "build", state: "done" },
    ...{ review: "open", provider: "claude", text: "x", context: [], earlier: [], target: null },
    ...{ transcript: [], approvals: [], seq: 1 },
    ...patch,
  }) as unknown as AgentRun;
const content = (runs = [run()]) =>
  ({
    thread: {
      ...{ id: "t1", workspaceId: "w1", title: "Tide tables", origin: "build" },
      parentThreadId: null,
    },
    draft: {
      ...{ text: "", attachments: [], mode: "build", provider: null, model: null },
      ...{ helpers: true, left: [], withReading: false },
    },
    runs,
    helpers: [],
    broughtFrom: null,
    copiedFrom: null,
  }) as unknown as ThreadContent;

const Nothing = () => <div />;
const panes: ShellPanes = {
  browser: Nothing,
  preview: Nothing,
  research: () => <p>Research desk</p>,
  researchList: () => <p>Research list</p>,
  notebook: () => <textarea aria-label="Page text" />,
  changes: Nothing,
  files: Nothing,
  editor: Nothing,
  terminal: Nothing,
  conversation: () => {
    let box!: HTMLTextAreaElement;
    createEffect(() => {
      if (takeFocus()) requestAnimationFrame(() => box.focus());
    });
    return (
      <div class="cv-composer">
        <textarea ref={box} aria-label="Message" />
      </div>
    );
  },
};
const plain = new Proxy({} as ShellActions, { get: () => async () => {} });
const settle = () => new Promise((done) => setTimeout(done, 30));
const message = () => screen.getByLabelText("Message");

async function open(width: number, layout: "browse" | "build", actions = plain) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  setWorkspace(project("w1"));
  setWorkspaces([project("w1"), project("w2")]);
  setTabs(reconcile([]));
  setSession(reconcile({ ...defaultSession(), layout }));
  render(() => (
    <>
      <Shell panes={panes} actions={actions} onSettings={() => {}} />
      <MenuHost />
    </>
  ));
  await showWorkspace();
}

/** Actions of which some are watched or slow. */
const withActions = (own: Partial<ShellActions>) =>
  new Proxy(own as ShellActions, {
    get: (target, name) => target[name as keyof ShellActions] ?? (async () => {}),
  });

beforeEach(async () => {
  calls.length = 0;
  answer = {};
  vi.mocked(call).mockImplementation((async (command: string, args: Args) => {
    calls.push({ command, args });
    const made = answer[command];
    if (made) return made(args);
    return command.endsWith("_list") ? [] : null;
  }) as typeof call);
  setConversation({ open: null, list: [], aside: [] });
  await endPreview();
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
  // jsdom has no layout: what is under a hidden element has no place on screen.
  Object.defineProperty(HTMLElement.prototype, "offsetParent", {
    configurable: true,
    get(this: HTMLElement) {
      return this.closest("[hidden]") ? null : document.body;
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("previewing proposed changes", () => {
  beforeEach(() => {
    answer = {
      thread_open: () => content(),
      preview_start: (a) => `http://127.0.0.1/${String(a.runId)}`,
      tab_create: () => ({ id: `tab-${calls.length}` }),
    };
  });
  const running = async () => {
    await open(1440, "build");
    await openThread("t1");
    setCommand("npm run dev");
    await previewFrom("r1");
    await startPreview();
    expect(status()).toBe("running");
    calls.length = 0;
  };

  it("runs nothing when another conversation is opened", async () => {
    await running();
    await newThread();
    await settle();
    expect(named("preview_start")).toEqual([]);
    expect(previewRun()).toBe("r1");
  });

  it("stops, and starts nothing, once the changes are decided", async () => {
    await running();
    answer.thread_open = () => content([run({ review: "accepted" })]);
    await openThread("t1");
    await settle();
    await newThread();
    await openThread("t1");
    await settle();
    expect(previewRun()).toBeNull();
    expect(status()).toBe("idle");
    expect(named("preview_start")).toEqual([]);
  });
});

describe("no longer trusting a project", () => {
  it("takes the preview away, and the open build shows as stopped", async () => {
    const heard: Record<string, ((payload: unknown) => void)[]> = {};
    vi.mocked(listen).mockImplementation((async (event: string, hear: (p: unknown) => void) => {
      heard[event] = [...(heard[event] ?? []), hear];
      return () => {};
    }) as typeof listen);
    const stop = await attachConversationEvents();
    answer = {
      thread_open: () => content([run({ state: "running" })]),
      preview_start: () => "http://127.0.0.1/r1",
      tab_create: () => ({ id: "preview-tab" }),
      // The core stops the project's builds and says so before it answers.
      workspace_set_trusted: () => {
        const said = {
          ...{ runId: "r1", threadId: "t1", at: 2, seq: 2, kind: "state" },
          ...{ state: "cancelled", message: null },
        };
        for (const hear of heard["agent:event"] ?? []) hear(said);
        return { ...project("w1"), trusted: false };
      },
    };
    await open(1440, "build");
    await openThread("t1");
    await previewFrom("r1");
    expect(previewTabId()).toBe("preview-tab");
    await setTrusted(project("w1"), false);
    expect(previewTabId()).toBeNull();
    expect(previewRun()).toBeNull();
    expect(status()).toBe("idle");
    expect(named("tab_close")).toContainEqual({ id: "preview-tab" });
    expect(runs()[0]?.state).toBe("cancelled");
    stop();
  });
});

describe("the list of conversations", () => {
  it("says a conversation waits when it or a helper of it needs an answer", () => {
    for (const state of ["running", "done"] as const) {
      const now = threadState(summary({ state, needsAnswer: true, helpersActive: 1 }), null);
      expect(now).toBe("approval");
      expect(needsYou(now)).toBe(true);
    }
  });

  it("says a conversation works while its helpers do, and keeps it from being deleted", () => {
    const t = summary({ state: "done", helpersActive: 2 });
    expect(threadState(t, null)).toBe("working");
    expect(holdReason(t, threadState(t, null))).not.toBeNull();
  });

  it("reads the open conversation from what is on screen, not from an older summary", () => {
    const t = summary({ state: "done", needsAnswer: true, helpersActive: 1 });
    expect(threadState(t, content([]))).toBe("done");
  });

  it("reads the list again after leaving a conversation", async () => {
    answer = { thread_list: () => [summary({})], thread_open: () => content() };
    await open(1440, "build");
    await openThread("t1");
    await settle();
    calls.length = 0;
    await newThread();
    await settle();
    expect(named("thread_list").length).toBeGreaterThan(0);
  });

  it("puts the keyboard in the message box after a choice in a narrow window", async () => {
    answer = {
      thread_list: () => [summary({})],
      rail_load: () => railOf([summary({})]),
      thread_open: () => content(),
    };
    await open(700, "build");
    fireEvent.click(screen.getByRole("radio", { name: "Conversations" }));
    fireEvent.click(await screen.findByRole("button", { name: "Tide tables" }));
    await waitFor(() => expect(document.activeElement).toBe(message()));
  });

  // On a slow computer an address typed right after a new conversation went into its message.
  it.each([
    ["stays where the person has begun to write", true],
    ["goes to a new conversation's message", false],
  ])("%s", async (_, elsewhere) => {
    let saved = () => {};
    answer = {
      thread_list: () => [summary({})],
      thread_open: () => content(),
      thread_save_draft: () => new Promise((done) => (saved = () => done(null))),
    };
    await open(1440, "browse");
    await openThread("t1");
    fireEvent.click(screen.getByRole("button", { name: "Ask Nagi" }));
    await waitFor(() => expect(document.activeElement).toBe(message()));
    patchDraft({ text: "Not sent yet" });
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    const address = screen.getByLabelText("Search the web or enter an address");
    if (elsewhere) {
      address.focus();
      fireEvent.input(address, { target: { value: "example.com" } });
    }
    await waitFor(() => expect(named("thread_save_draft")).toHaveLength(1));
    saved();
    await waitFor(() => expect(draft().text).toBe(""));
    await settle();
    expect(document.activeElement).toBe(elsewhere ? address : message());
  });

  it("goes on from the next conversation after one is deleted, and from the last one after that", async () => {
    const titles = ["First", "Second", "Third"];
    let list = titles.map((title, i) => summary({ id: title, title, activeAt: 9 - i }));
    answer = {
      thread_list: () => list,
      rail_load: () => railOf(list),
      thread_open: () => content(),
      thread_delete: ({ threadId }) => {
        list = list.filter((t) => t.id !== threadId);
        return null;
      },
    };
    await open(1440, "build");
    for (const [title, next] of [
      ["Second", "Third"],
      ["Third", "First"],
    ]) {
      const row = await screen.findByRole("button", { name: title as string });
      row.focus();
      fireEvent.keyDown(row, { key: "Delete" });
      fireEvent.click(await screen.findByRole("button", { name: "Delete conversation" }));
      const expected = () => screen.getByRole("button", { name: next as string });
      await waitFor(() => expect(document.activeElement).toBe(expected()));
    }
  });

  it("keeps the keyboard on the name after it is renamed or left as it was", async () => {
    answer = { thread_list: () => [summary({})], thread_open: () => content() };
    await open(1440, "build");
    await openThread("t1");
    for (const key of ["Enter", "Escape"]) {
      const name = () => within(screen.getByRole("heading")).getByRole("button");
      fireEvent.click(name());
      const field = screen.getByLabelText("Conversation name");
      await settle();
      fireEvent.keyDown(field, { key });
      await waitFor(() => expect(document.activeElement).toBe(name()));
    }
  });
});

describe("changing project from Build", () => {
  it("starts the next project's message as a change, and saves that layout", async () => {
    answer = {
      workspace_touch: (a) => project(a.id),
      session_load: () => null,
    };
    createRoot(() =>
      createEffect(
        on(
          () => workspace()?.id,
          () => void showWorkspace(),
          { defer: true },
        ),
      ),
    );
    const actions = new Proxy({} as ShellActions, {
      get: (_, name) => (name === "openWorkspace" ? openWorkspace : async () => {}),
    });
    await open(1440, "build", actions);
    calls.length = 0;
    // Switch to grouped view to use the per-project new conversation button.
    fireEvent.click(screen.getByRole("button", { name: /Projects and filters/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Group by project" }));
    fireEvent.click(await screen.findByRole("button", { name: "New conversation in w2" }));
    await waitFor(() => {
      const saved = named("session_save");
      expect(saved.map((s) => [s.workspaceId, (s.state as SessionState).layout])).toContainEqual([
        "w2",
        "build",
      ]);
    });
    expect(draft().mode).toBe("build");
  });
});

describe("keys and commands", () => {
  const key = (k: string, code: string) =>
    fireEvent.keyDown(document.body, { key: k, code, ctrlKey: true });

  it("reaches the notebook with F6 after both side panels have been open", async () => {
    await open(1440, "browse");
    key("j", "KeyJ");
    fireEvent.click(screen.getByRole("button", { name: "Notebook" }));
    const reached = new Set<Element | null>();
    for (let i = 0; i < 8; i++) {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "F6", code: "F6" });
      reached.add(document.activeElement);
    }
    expect(reached).toContain(screen.getByLabelText("Page text"));
  });

  it("offers to show Ask Nagi while the notebook is the panel on screen", async () => {
    await open(1440, "browse");
    key("j", "KeyJ");
    fireEvent.click(screen.getByRole("button", { name: "Notebook" }));
    key("k", "KeyK");
    await screen.findByText("Show Ask Nagi");
    expect(screen.queryByText("Hide Ask Nagi")).toBeNull();
    expect(screen.getByText("Hide notebook")).toBeTruthy();
  });
});

describe("Changes", () => {
  it("says that Git failed, even after it has worked", async () => {
    const { AppError } = await import("../../lib/ipc");
    let fail = false;
    answer = {
      git_status: () => {
        if (fail) throw new AppError("git", "Git stopped.");
        return { repository: true, branch: "main", files: [] };
      },
      git_diff: () => "",
    };
    setWorkspace(project("w1"));
    render(() => <ReviewPane />);
    await screen.findByText("main");
    fail = true;
    projectChanged();
    expect((await screen.findByRole("alert")).textContent).toContain("Git stopped.");
    expect(screen.queryByText("No changes since the last commit.")).toBeNull();
  });
});

describe("typing right after Ctrl+T", () => {
  const field = () => screen.getByLabelText<HTMLInputElement>("Address or search");
  const old = {
    ...{ id: "a", workspaceId: "w1", url: "https://old.example/", title: "Old", position: 0 },
    ...{ pinned: false, scrollY: 0, lastActiveAt: 1 },
  };
  const start = async () => {
    let arrive!: () => void;
    const navigateInput = vi.fn(async () => {});
    const actions = withActions({
      navigateInput,
      newTab: () =>
        new Promise<void>((done) => {
          arrive = () => {
            setTabs([old, { ...old, id: "b", url: "nagi:newtab", title: "", position: 1 }]);
            setSession("activeTabId", "b");
            done();
          };
        }),
    });
    await open(1400, "browse", actions);
    setTabs([old]);
    setSession("activeTabId", "a");
    fireEvent.keyDown(document.body, { key: "t", code: "KeyT", ctrlKey: true });
    await waitFor(() => expect(document.activeElement).toBe(field()));
    expect(field().value).toBe("");
    return { arrive: () => arrive(), navigateInput };
  };

  it("keeps the words when the tab arrives", async () => {
    const { arrive } = await start();
    fireEvent.input(field(), { target: { value: "tides" } });
    arrive();
    await settle();
    // The new page has a search field of its own, which takes over what was typed.
    const page = screen.getByLabelText<HTMLInputElement>("Search the web or enter an address");
    expect(page.value).toBe("tides");
    expect(document.activeElement).toBe(page);
    expect(field().value).toBe("New tab");
  });

  it("keeps a keyword named before the tab arrived", async () => {
    const { arrive } = await start();
    const bar = field();
    fireEvent.input(bar, { target: { value: "g " } });
    fireEvent.input(bar, { target: { value: "tides" } });
    arrive();
    await settle();
    // The page's own field names the engine now.
    const page = screen.getByLabelText<HTMLInputElement>("Search Google");
    expect(page).not.toBe(bar);
    expect(document.activeElement).toBe(page);
    expect(page.value).toBe("tides");
  });

  it("opens the address in the new tab, never in the old one", async () => {
    const { arrive, navigateInput } = await start();
    fireEvent.input(field(), { target: { value: "tides" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    await settle();
    expect(navigateInput).not.toHaveBeenCalled();
    arrive();
    await waitFor(() => expect(navigateInput).toHaveBeenCalledWith("tides", "b"));
    await settle();
    expect(document.activeElement).not.toBe(field());
  });
});
