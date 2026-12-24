// @vitest-environment jsdom
/** The whole shell: what starts by itself, where the keyboard goes and what lists say. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createEffect, createRoot, on } from "solid-js";
import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  openWorkspace,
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
import { call } from "../../lib/ipc";
import { defaultSession } from "../../lib/session";
import { MenuHost } from "../../ui";
import { endPreview, previewFrom, previewRun, ReviewPane } from "../build";
import { setCommand, startPreview, status } from "../build/preview-state";
import { projectChanged } from "../build/review-state";
import {
  draft,
  newThread,
  openThread,
  setConversation,
  showWorkspace,
  takeFocus,
} from "../conversation/state";
import { Shell } from "./Shell";
import { keepReason, threadWord } from "./threads";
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

type Args = Record<string, unknown> & { id: string; threadId: string; workspaceId: string };
const calls: { command: string; args: Args }[] = [];
let answer: Record<string, (args: Args) => unknown> = {};
const named = (command: string) => calls.filter((c) => c.command === command).map((c) => c.args);

const project = (id: string): Workspace => ({
  ...{ id, name: id, path: `/p/${id}`, trusted: true, createdAt: 1, lastOpenedAt: 1 },
});
const summary = (patch: Partial<ThreadSummary>) =>
  ({
    ...{ id: "t1", workspaceId: "w1", title: "Tide tables", state: null },
    ...{ reviewOpen: false, needsAnswer: false, helpersActive: 0 },
    ...patch,
  }) as ThreadSummary;
const run = (patch: Partial<AgentRun> = {}) =>
  ({
    ...{ id: "r1", threadId: "t1", workspaceId: "w1", mode: "build", state: "done" },
    ...{ review: "open", provider: "claude", text: "x", context: [], earlier: [], target: null },
    ...{ transcript: [], approvals: [], seq: 1 },
    ...patch,
  }) as unknown as AgentRun;
const content = (runs = [run()]) =>
  ({
    thread: { id: "t1", workspaceId: "w1", title: "Tide tables", parentThreadId: null },
    draft: {
      ...{ text: "", attachments: [], mode: "build", provider: null, model: null },
      ...{ helpers: true, left: [], withReading: false },
    },
    runs,
    helpers: [],
  }) as unknown as ThreadContent;

const Nothing = () => <div />;
const panes: ShellPanes = {
  browser: Nothing,
  preview: Nothing,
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

describe("the list of conversations", () => {
  it("says a conversation waits when it or a helper of it needs an answer", () => {
    for (const state of ["running", "done"] as const) {
      const word = threadWord(summary({ state, needsAnswer: true, helpersActive: 1 }), null);
      expect(word).toBe("Waiting for you");
    }
  });

  it("says a conversation works while its helpers do, and keeps it from being deleted", () => {
    const word = threadWord(summary({ state: "done", helpersActive: 2 }), null);
    expect(word).toBe("Working");
    expect(keepReason(word)).not.toBeNull();
  });

  it("reads the open conversation from what is on screen, not from an older summary", () => {
    expect(threadWord(summary({ needsAnswer: true, helpersActive: 1 }), content([]))).toBeNull();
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
    answer = { thread_list: () => [summary({})], thread_open: () => content() };
    await open(700, "build");
    fireEvent.click(screen.getByRole("radio", { name: "Conversations" }));
    fireEvent.click(await screen.findByRole("button", { name: "Tide tables" }));
    await waitFor(() => expect(document.activeElement).toBe(message()));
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
    const others = screen.getByRole("list", { name: "Other projects" });
    fireEvent.click(within(others).getByRole("button", { name: "w2" }));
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
