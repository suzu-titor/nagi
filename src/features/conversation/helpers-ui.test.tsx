// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProvider, Thread, ThreadContent, Workspace } from "../../lib/contracts";
import { draft, run } from "./fixtures";

const core = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  threads: new Map<string, unknown>(),
  failPrompt: false,
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  on: async () => () => {},
  call: async (name: string, args: Record<string, unknown>) => {
    core.calls.push([name, structuredClone(args)]);
    if (name === "thread_open") return structuredClone(core.threads.get(args.threadId as string));
    if (name === "thread_list") return [];
    if (name === "agent_delegate") {
      return { id: "h2", workspaceId: "w1", title: "Write tests", parentThreadId: "a" };
    }
    if (name === "run_prompt") {
      if (core.failPrompt) throw new Error("The prompt is gone.");
      return "THE PROMPT";
    }
    return null;
  },
}));
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollTo = () => {};

const { setWorkspace } = await import("../../lib/app-state");
const state = await import("./state");
const { Conversation } = await import("./Conversation");
const { RunView } = await import("./RunView");

const thread = (id: string, patch: Partial<Thread> = {}): Thread => ({
  id,
  workspaceId: "w1",
  title: id,
  temporary: false,
  origin: null,
  parentThreadId: null,
  parentRunId: null,
  createdAt: 1,
  updatedAt: 1,
  ...patch,
});
const helper = (id: string, title: string, parentRunId: string | null, patch = {}) => ({
  thread: thread(id, { title, parentThreadId: "a", parentRunId }),
  runs: [run(`${id}-run`, { threadId: id, mode: "build", ...patch })],
});
const open = async (id: string, patch: Partial<ThreadContent>) => {
  core.threads.set(id, {
    thread: thread(id),
    draft: draft(),
    runs: [],
    helpers: [],
    ...patch,
  });
  await state.openThread(id);
};
const provider = (): AgentProvider => ({
  id: "claude",
  name: "Claude Code",
  available: true,
  version: "1",
  reason: null,
  readingReason: null,
  helpersReason: null,
  asksEdits: true,
  efforts: [],
  models: [],
});
const surface = {
  compact: false,
  pageId: null,
  onOpenUrl: () => {},
  onTrust: () => {},
  onSaveToNotebook: async () => false,
  onBuild: () => {},
  onPreview: () => {},
};
const sent = (name: string) => core.calls.filter(([n]) => n === name).map(([, args]) => args);
const view = () =>
  render(() => (
    <RunView run={state.runs()[0] as never} helpers={[]} nameOf={() => ""} surface={surface} last />
  ));

beforeEach(async () => {
  core.threads.clear();
  core.failPrompt = false;
  setWorkspace({ id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace);
  state.setProviders([provider()]);
  await state.newThread();
  core.calls.length = 0;
});
afterEach(cleanup);

describe("helpers", () => {
  it("keeps a helper's words off the lead's reply, and stops only that helper", async () => {
    await open("a", {
      runs: [
        run("r1", { threadId: "a", mode: "build", transcript: [{ kind: "text", text: "Lead." }] }),
      ],
      helpers: [helper("h1", "Write tests", "r1", { state: "running", transcript: [] })],
    });
    state.receive({
      threadId: "h1",
      runId: "h1-run",
      at: 2,
      seq: 1,
      kind: "text",
      text: "Helper only.",
    });
    expect(state.runs()[0]?.transcript).toEqual([{ kind: "text", text: "Lead." }]);
    expect(state.runById("h1-run")?.transcript).toEqual([{ kind: "text", text: "Helper only." }]);
    render(() => <Conversation {...surface} />);
    fireEvent.click(screen.getByRole("button", { name: /Write tests/ }));
    fireEvent.click(screen.getByRole("button", { name: "Stop this helper" }));
    expect(sent("agent_cancel")).toEqual([{ runId: "h1-run" }]);
    expect(screen.getByText("Lead.")).toBeTruthy();
  });

  it("does not show another conversation's helper after switching", async () => {
    await open("a", {
      runs: [run("r1", { threadId: "a", mode: "build" })],
      helpers: [helper("h1", "Write tests", "r1")],
    });
    render(() => <Conversation {...surface} />);
    expect(screen.getByRole("region", { name: "1 helper" })).toBeTruthy();
    await open("b", {
      runs: [run("r2", { threadId: "b", transcript: [{ kind: "text", text: "B." }] })],
    });
    expect(screen.queryByRole("region", { name: "1 helper" })).toBeNull();
    expect(screen.queryByText("helper's report")).toBeNull();
    expect(screen.getByText("B.")).toBeTruthy();
  });

  it("hands work over without sending the conversation, and starts from open changes", async () => {
    await open("a", {
      runs: [run("r1", { threadId: "a", mode: "build", review: "open" })],
      draft: draft({ text: "still writing" }),
    });
    view();
    fireEvent.click(screen.getByRole("button", { name: "Hand to a helper…" }));
    expect(screen.getByText(/starting from these changes/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Write tests" }));
    fireEvent.click(screen.getByRole("button", { name: "Start helper" }));
    await waitFor(() => expect(sent("agent_delegate")).toHaveLength(1));
    expect(sent("agent_delegate")[0]).toMatchObject({
      threadId: "a",
      title: "Write tests",
      shareRunId: "r1",
    });
    expect(sent("agent_start")).toEqual([]);
    expect(state.draft().text).toBe("still writing");
  });
});

describe("what a finished message was sent", () => {
  it("loads the exact prompt only when asked", async () => {
    await open("a", {
      runs: [run("r1", { threadId: "a", earlier: ["r0"], text: "And then?" })],
    });
    view();
    expect(sent("run_prompt")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "What was sent" }));
    expect(await screen.findByText("THE PROMPT")).toBeTruthy();
    expect(sent("run_prompt")).toEqual([{ runId: "r1" }]);
  });

  it("says so when the exact prompt cannot be loaded", async () => {
    core.failPrompt = true;
    await open("a", {
      runs: [run("r1", { threadId: "a", earlier: ["r0"], text: "And then?" })],
    });
    view();
    fireEvent.click(screen.getByRole("button", { name: "What was sent" }));
    expect(await screen.findByText("What was sent could not be loaded.")).toBeTruthy();
  });
});
