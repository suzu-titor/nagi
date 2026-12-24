import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentProvider, ThreadContent, Workspace } from "../../lib/contracts";
import { draft as emptyDraft, page, run } from "./fixtures";

const core = vi.hoisted(() => ({
  calls: [] as [string, unknown][],
  threads: new Map<string, unknown>(),
  waits: new Map<string, Promise<unknown>>(),
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: async (name: string, args: { threadId?: string }) => {
    core.calls.push([name, structuredClone(args)]);
    await core.waits.get(`${name}:${args?.threadId}`);
    if (name === "thread_open") return structuredClone(core.threads.get(args.threadId as string));
    if (name === "thread_list") return [];
    if (name === "thread_create") return { ...thread("made"), title: "New conversation" };
    if (name === "ask_start" || name === "agent_start") return "run-new";
    return null;
  },
}));

const { setSession, setWorkspace } = await import("../../lib/app-state");
const state = await import("./state");

const thread = (id: string) => ({
  id,
  workspaceId: "w1",
  title: id,
  temporary: false,
  parentThreadId: null,
  parentRunId: null,
  createdAt: 1,
  updatedAt: 1,
});
const content = (id: string, patch: Partial<ThreadContent> = {}): ThreadContent => ({
  thread: thread(id),
  draft: emptyDraft(),
  runs: [],
  helpers: [],
  ...patch,
});
const provider = (id: AgentProvider["id"], patch: Partial<AgentProvider> = {}): AgentProvider => ({
  id,
  name: id,
  available: true,
  version: "1",
  reason: null,
  readingReason: null,
  models: [],
  ...patch,
});
const text = (threadId: string, runId: string, seq: number, words: string): AgentEvent => ({
  threadId,
  runId,
  at: 1,
  kind: "text",
  seq,
  text: words,
});
const called = (name: string) => core.calls.filter(([n]) => n === name).map(([, args]) => args);

beforeEach(async () => {
  core.waits.clear();
  core.threads.clear();
  setWorkspace({ id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace);
  state.setProviders([provider("claude"), provider("codex")]);
  await state.newThread();
  core.calls.length = 0;
});

describe("conversations stay apart", () => {
  it("ignores what arrives for another conversation", async () => {
    core.threads.set("a", content("a", { runs: [run("r1", { state: "running", threadId: "a" })] }));
    await state.openThread("a");
    state.receive(text("b", "r9", 1, "not yours"));
    state.receive(text("a", "r1", 1, " and more"));
    expect(state.runs().map((r) => r.id)).toEqual(["r1"]);
    expect(state.runs()[0]?.transcript).toEqual([{ kind: "text", text: "Reply r1 and more" }]);
  });

  it("shows the conversation opened last, even when an earlier one loads later", async () => {
    let release = () => {};
    core.waits.set("thread_open:slow", new Promise<void>((done) => (release = done)));
    core.threads.set("slow", content("slow"));
    core.threads.set("quick", content("quick"));
    const slow = state.openThread("slow");
    await state.openThread("quick");
    release();
    await slow;
    expect(state.threadId()).toBe("quick");
  });

  it("starts a new conversation without anything from the last one", async () => {
    core.threads.set(
      "a",
      content("a", {
        runs: [run("r1", { context: [page("S1", ["Secret."])] })],
        draft: emptyDraft({ text: "half written", mode: "build" }),
      }),
    );
    await state.openThread("a");
    await state.newThread();
    expect(state.runs()).toEqual([]);
    expect(state.draft()).toMatchObject({ text: "", attachments: [], left: [], mode: "ask" });
    expect(state.turn().prompt).toBe("");
  });

  it("starts out as a change in Build, and as a question where there is no project", async () => {
    setSession("layout", "build");
    await state.newThread();
    expect(state.draft().mode).toBe("build");
    setWorkspace({ id: "w1", name: "Browsing", path: null, trusted: false } as Workspace);
    await state.newThread();
    expect(state.draft().mode).toBe("ask");
    setSession("layout", "browse");
  });
});

describe("what arrives while loading", () => {
  it("is not shown twice", async () => {
    const running = run("r1", {
      threadId: "a",
      state: "running",
      seq: 2,
      transcript: [{ kind: "text", text: "One two" }],
    });
    core.threads.set("a", content("a", { runs: [running] }));
    await state.openThread("a");
    state.receive(text("a", "r1", 2, " two"));
    state.receive(text("a", "r1", 3, " three"));
    expect(state.runs()[0]?.transcript).toEqual([{ kind: "text", text: "One two three" }]);
  });

  it("closes questions that can no longer be answered when a run ends", async () => {
    core.threads.set("a", content("a", { runs: [run("r1", { threadId: "a", state: "running" })] }));
    await state.openThread("a");
    const base = { threadId: "a", runId: "r1", at: 5 };
    state.receive({ ...base, kind: "approval", requestId: "q1", name: "Bash", detail: "ls" });
    state.receive({ ...base, kind: "state", state: "cancelled", message: null });
    expect(state.runs()[0]?.approvals[0]?.answer).toBe("expired");
  });
});

describe("sending", () => {
  it("sends a question through the path without tools", async () => {
    core.threads.set("made", content("made"));
    state.patchDraft({ text: "Why?" });
    await state.send();
    expect(called("ask_start")).toHaveLength(1);
    expect(called("agent_start")).toHaveLength(0);
    expect(state.draft().text).toBe("");
  });

  it("never picks another assistant when the chosen one can't read", async () => {
    state.setProviders([
      provider("codex", { readingReason: "Can't turn tools off" }),
      provider("claude"),
    ]);
    state.patchDraft({ provider: "codex" });
    expect(state.chosenProvider()?.id).toBe("codex");
    await expect(state.askNow({ text: "Hi", attachments: [], target: null })).rejects.toThrow(
      "Can't turn tools off",
    );
    expect(called("ask_start")).toHaveLength(0);
  });

  it("asks before another assistant sees the earlier part", async () => {
    core.threads.set("a", content("a", { runs: [run("r1", { provider: "claude" })] }));
    await state.openThread("a");
    expect(state.newRecipient()).toBeUndefined();
    state.patchDraft({ provider: "codex" });
    expect(state.newRecipient()?.id).toBe("codex");
    state.removeContext("r1");
    expect(state.newRecipient()).toBeUndefined();
  });

  it("only prepares a build and starts nothing", () => {
    state.prepareBuild([{ kind: "note", id: "n1", title: "Brief", content: "Do it", sources: [] }]);
    expect(state.draft()).toMatchObject({ mode: "build", withReading: false });
    expect(state.draft().attachments).toHaveLength(1);
    expect(called("agent_start")).toHaveLength(0);
  });
});
