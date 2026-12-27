import { reconcile } from "solid-js/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentEvent,
  AgentProvider,
  PageCapture,
  ThreadContent,
  Workspace,
} from "../../lib/contracts";
import { defaultSession } from "../../lib/session";
import { draft as emptyDraft, note, page, run } from "./fixtures";

const core = vi.hoisted(() => ({
  calls: [] as [string, unknown][],
  threads: new Map<string, unknown>(),
  waits: new Map<string, Promise<unknown>>(),
  fail: new Set<string>(),
  handlers: {} as Record<string, (e: unknown) => void>,
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  on: async (name: string, handler: (e: unknown) => void) => {
    core.handlers[name] = handler;
    return () => {};
  },
  call: async (name: string, args: { threadId?: string }) => {
    core.calls.push([name, structuredClone(args)]);
    // Taken before waiting: an answer can be older than what happens meanwhile.
    const saved = structuredClone(core.threads.get(args?.threadId as string));
    await core.waits.get(args?.threadId ? `${name}:${args.threadId}` : name);
    if (core.fail.has(name)) throw new Error(`${name} failed`);
    if (name === "thread_open") return saved;
    if (name === "browser_read") return capture("https://slow.example.com/");
    if (name === "thread_list") return [];
    if (name === "thread_create") return { ...thread("made"), title: "New conversation" };
    if (name === "ask_start" || name === "agent_start") return "run-new";
    return null;
  },
}));

const { setSession, setWorkspace } = await import("../../lib/app-state");
const state = await import("./state");
const { readPage } = await import("./read");
const { flushAll } = await import("../../lib/flush");

const thread = (id: string) => ({
  id,
  workspaceId: "w1",
  title: id,
  temporary: false,
  origin: null,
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
  broughtFrom: null,
  copiedFrom: null,
  ...patch,
});
const provider = (id: AgentProvider["id"], patch: Partial<AgentProvider> = {}): AgentProvider => ({
  id,
  name: id,
  available: true,
  version: "1",
  reason: null,
  readingReason: null,
  helpersReason: null,
  asksEdits: true,
  efforts: [],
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
const capture = (url: string): PageCapture => ({
  id: crypto.randomUUID(),
  tabId: "t1",
  scope: "page",
  source: { url, title: "A page", capturedAt: 1 },
  blocks: [{ id: "p1", kind: "paragraph", level: null, text: "Words" }],
  characters: 5,
  omitted: { truncated: false, frames: 0, fields: 0 },
});
/** Holds a command back until it is opened. */
const hold = (name: string) => {
  let open = () => {};
  core.waits.set(name, new Promise<void>((done) => (open = done)));
  return () => {
    core.waits.delete(name);
    open();
  };
};
const tick = (ms = 0) => new Promise((done) => setTimeout(done, ms));
const savedDrafts = () =>
  (called("thread_save_draft") as { threadId: string; draft: { text: string } }[]).map((c) => [
    c.threadId,
    c.draft.text,
  ]);
const called = (name: string) => core.calls.filter(([n]) => n === name).map(([, args]) => args);

beforeEach(async () => {
  core.waits.clear();
  core.threads.clear();
  core.fail.clear();
  setSession(reconcile(defaultSession()));
  setWorkspace({ id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace);
  state.setProviders([provider("claude"), provider("codex")]);
  await state.showWorkspace();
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
    state.receive({
      ...base,
      seq: 1,
      kind: "approval",
      requestId: "q1",
      name: "Bash",
      detail: "ls",
    });
    state.receive({ ...base, seq: 2, kind: "state", state: "cancelled", message: null });
    expect(state.runs()[0]?.approvals[0]?.answer).toBe("expired");
  });

  const speaking = (seq = 1, words = "One") =>
    run("r1", {
      threadId: "a",
      state: "running",
      seq,
      transcript: [{ kind: "text", text: words }],
    });
  const asks = (threadId: string, runId: string, seq: number): AgentEvent => ({
    threadId,
    runId,
    at: 1,
    seq,
    kind: "approval",
    requestId: "q1",
    name: "Bash",
    detail: "ls",
  });

  it("is not lost when what was loaded is older", async () => {
    core.threads.set("a", content("a", { runs: [speaking()] }));
    await state.openThread("a");
    const open = hold("thread_open:a");
    const loading = state.openThread("a");
    state.receive(text("a", "r1", 2, " two"));
    state.receive(asks("a", "r1", 3));
    open();
    await loading;
    state.receive(text("a", "r1", 4, " three"));
    expect(state.runs()[0]?.transcript).toEqual([{ kind: "text", text: "One two three" }]);
    expect(state.runs()[0]?.approvals).toHaveLength(1);
  });

  it("keeps what a new helper says before its conversation is known", async () => {
    core.threads.set("a", content("a", { runs: [speaking()] }));
    await state.openThread("a");
    state.receive(asks("h1", "hr", 1));
    const helper = {
      thread: { ...thread("h1"), parentThreadId: "a", parentRunId: "r1" },
      runs: [run("hr", { threadId: "h1", state: "running", transcript: [] })],
    };
    core.threads.set("a", content("a", { runs: [speaking()], helpers: [helper] }));
    await state.openThread("a");
    expect(state.runById("hr")?.approvals).toHaveLength(1);
  });

  it("shows what was decided about a helper's changes", async () => {
    const stop = await state.attachConversationEvents();
    const helper = (review: "open" | "accepted") => ({
      thread: { ...thread("h1"), parentThreadId: "a" },
      runs: [run("hr", { threadId: "h1", mode: "build", review })],
    });
    core.threads.set("a", content("a", { helpers: [helper("open")] }));
    await state.openThread("a");
    core.threads.set("a", content("a", { helpers: [helper("accepted")] }));
    core.handlers["thread:changed"]?.({ workspaceId: "w1", threadId: "h1" });
    await vi.waitFor(() => expect(state.runById("hr")?.review).toBe("accepted"));
    stop();
  });

  it("does not stop another conversation from opening", async () => {
    const stop = await state.attachConversationEvents();
    core.threads.set("a", content("a"));
    core.threads.set("b", content("b"));
    await state.openThread("a");
    const open = hold("thread_open:b");
    const going = state.openThread("b");
    core.handlers["thread:changed"]?.({ workspaceId: "w1", threadId: "a" });
    await tick(60);
    open();
    await going;
    expect(state.threadId()).toBe("b");
    stop();
  });
});

describe("what is being written", () => {
  beforeEach(() => {
    core.threads.set("a", content("a"));
    core.threads.set("b", content("b"));
  });

  it("follows what another window writes in it, unless something newer is here", async () => {
    await state.openThread("a");
    state.draftElsewhere("a", emptyDraft({ text: "From there" }));
    expect(state.draft().text).toBe("From there");
    state.patchDraft({ text: "From here" });
    state.draftElsewhere("a", emptyDraft({ text: "Late" }));
    expect(state.draft().text).toBe("From here");
    await state.flushDraft();
    state.draftElsewhere("b", emptyDraft({ text: "Another one" }));
    expect(state.draft().text).toBe("From here");
  });

  it("saves a first message that is still making its conversation", async () => {
    const open = hold("thread_create");
    state.patchDraft({ text: "Just begun" });
    const saved = flushAll();
    await tick();
    open();
    await saved;
    expect(called("thread_save_draft")).toMatchObject([{ draft: { text: "Just begun" } }]);
  });

  it("keeps what is typed while a message is being sent", async () => {
    await state.openThread("a");
    state.patchDraft({ text: "First" });
    const open = hold("ask_start:a");
    const sending = state.send();
    await tick();
    state.patchDraft({ text: "First and a new thought" });
    open();
    await sending;
    expect(state.draft().text).toBe("and a new thought");
  });

  it("does not bring a sent message back when the person left meanwhile", async () => {
    await state.openThread("a");
    state.patchDraft({ text: "Send me" });
    const open = hold("ask_start:a");
    const sending = state.send();
    await tick();
    await state.openThread("b");
    open();
    await sending;
    await state.flushDraft();
    expect(savedDrafts().at(-1)).toEqual(["a", ""]);
    expect(state.threadId()).toBe("b");
  });

  it("goes into the saved conversation when it was typed before that had loaded", async () => {
    core.threads.set("saved", content("saved", { runs: [run("r1")] }));
    setSession("talks", "browse", "threadId", "saved");
    const open = hold("thread_open:saved");
    const opening = state.showWorkspace();
    await tick();
    state.patchDraft({ text: "H" });
    await tick();
    open();
    await opening;
    expect(state.threadId()).toBe("saved");
    expect(state.draft().text).toBe("H");
    expect(called("thread_create")).toHaveLength(0);
  });

  it("saves two conversations written in quick succession", async () => {
    await state.openThread("a");
    state.patchDraft({ text: "typed in a" });
    const open = hold("thread_open:b");
    const going = state.openThread("b");
    await tick();
    state.patchDraft({ text: "typed in a, and more" });
    open();
    await going;
    state.patchDraft({ text: "typed in b" });
    await state.flushDraft();
    expect(savedDrafts().slice(-2)).toEqual([
      ["a", "typed in a, and more"],
      ["b", "typed in b"],
    ]);
  });

  it("lets the person go on when a draft cannot be saved, and keeps it", async () => {
    await state.openThread("a");
    state.patchDraft({ text: "precious" });
    core.fail.add("thread_save_draft");
    await state.openThread("b");
    expect(state.threadId()).toBe("b");
    expect(state.notice()?.text).toContain("could not be saved");
    await state.openThread("a");
    expect(state.draft().text).toBe("precious");
    core.fail.clear();
    await state.flushDraft();
  });

  it("puts a page only into the conversation it was read for", async () => {
    await state.openThread("a");
    const open = hold("browser_read");
    const reading = readPage("t1", "page");
    await tick();
    await state.openThread("b");
    open();
    expect(await reading).toBe(false);
    expect(state.draft().attachments).toEqual([]);
  });

  it("never gives two sources the same label, not even just after sending", async () => {
    await state.openThread("a");
    state.addCapture(capture("https://one.example.com/"));
    state.patchDraft({ text: "Q" });
    const open = hold("thread_open:a");
    const sending = state.send();
    await tick();
    state.addCapture(capture("https://two.example.com/"));
    expect(state.draft().attachments).toMatchObject([{ label: "S2" }]);
    open();
    await sending;
  });

  it("replaces a page that is read again before sending", async () => {
    await state.openThread("a");
    state.addCapture(capture("https://one.example.com/"));
    state.addCapture(capture("https://one.example.com/"));
    expect(state.draft().attachments).toHaveLength(1);
  });

  it("can put back what was left out, and older messages do not move up", async () => {
    const long = [{ kind: "text" as const, text: "x".repeat(5_000) }];
    const many = Array.from({ length: 20 }, (_, i) => run(`r${i}`, { transcript: long }));
    core.threads.set("a", content("a", { runs: many }));
    await state.openThread("a");
    const before = state.turn().earlier.map((r) => r.id);
    state.removeContext(...before);
    expect(state.turn().earlier).toEqual([]);
    expect(state.leftOut()).toHaveLength(20);
    state.putBack();
    expect(state.turn().earlier.map((r) => r.id)).toEqual(before);
  });
});

describe("sending", () => {
  it("sends a question through the path without tools", async () => {
    core.threads.set("made", content("made"));
    state.patchDraft({ text: "Why?" });
    // Which run it is comes from the core: a quick one can be over before it is on screen.
    expect(await state.send()).toBe("run-new");
    expect(state.runs().map((r) => r.id)).not.toContain("run-new");
    expect(called("ask_start")).toHaveLength(1);
    expect(called("agent_start")).toHaveLength(0);
    expect(state.draft().text).toBe("");
  });

  const target = {
    noteId: "n1",
    original: "It dries.",
    action: "rewrite",
    outcome: "open",
  } as const;

  it("never picks another provider when the chosen one can't read", async () => {
    state.setProviders([
      provider("codex", { readingReason: "Can't turn tools off" }),
      provider("claude"),
    ]);
    state.patchDraft({ provider: "codex" });
    expect(state.chosenProvider()?.id).toBe("codex");
    await expect(state.askNow({ text: "Hi", attachments: [], target })).rejects.toThrow(
      "Can't turn tools off",
    );
    expect(called("ask_start")).toHaveLength(0);
  });

  it("sends nothing from earlier with a question about a note", async () => {
    const earlier = run("r1", { context: [page("S1", ["Private."])] });
    core.threads.set("a", content("a", { runs: [earlier] }));
    await state.openThread("a");
    await state.askNow({ text: "Rewrite this.", attachments: [note("n1", "It dries.")], target });
    const [sent] = called("ask_start") as { prompt: string; earlier: string[] }[];
    expect(sent?.prompt).toContain("It dries.");
    expect(sent?.prompt).not.toContain("Private.");
    expect(sent?.prompt).not.toContain("Question r1");
    expect(sent?.earlier).toEqual([]);
  });

  it("waits for a decision that is being saved, and starts from what it left", async () => {
    const changed = run("r1", { mode: "build", review: "open" });
    core.threads.set("a", content("a", { runs: [changed] }));
    await state.openThread("a");
    state.patchDraft({ mode: "build", text: "Now the tests" });
    expect(state.continuedRun()?.id).toBe("r1");
    const saved = hold("agent_reject");
    const deciding = state.decide("r1", null);
    const sending = state.send();
    await tick();
    expect(called("agent_start")).toHaveLength(0);
    saved();
    await Promise.all([deciding, sending]);
    const [sent] = called("agent_start") as { continueRunId: string | null }[];
    expect(sent?.continueRunId).toBeNull();
  });

  it("sends nothing when another conversation was opened while a decision was saved", async () => {
    core.threads.set("a", content("a", { runs: [run("r1", { mode: "build", review: "open" })] }));
    core.threads.set("b", content("b"));
    await state.openThread("a");
    state.patchDraft({ mode: "build", text: "Now the tests" });
    const saved = hold("agent_accept");
    const deciding = state.decide("r1", ["a.txt"]);
    const sending = state.send();
    await state.openThread("b");
    state.patchDraft({ text: "Something else" });
    saved();
    await Promise.all([deciding, sending]);
    expect(called("agent_start")).toHaveLength(0);
    expect(called("ask_start")).toHaveLength(0);
    expect(state.draft().text).toBe("Something else");
  });

  it("does not report a question as failed when only showing it failed", async () => {
    core.threads.set("a", content("a"));
    await state.openThread("a");
    core.fail.add("thread_open");
    await expect(state.askNow({ text: "Hi", attachments: [], target })).resolves.toBe("run-new");
  });

  it("asks before another provider sees the earlier part, once per conversation", async () => {
    const codex = { draft: emptyDraft({ provider: "codex", text: "And?" }) } as const;
    core.threads.set("a", content("a", { runs: [run("r1")], ...codex }));
    core.threads.set("b", content("b", { runs: [run("r2")], ...codex }));
    await state.openThread("a");
    expect(state.newRecipient()).toMatchObject({ provider: { id: "codex" }, keys: ["r1"] });
    await state.send();
    expect(called("ask_start")).toHaveLength(0);
    state.share("codex", ["r1"]);
    expect(state.newRecipient()).toBeUndefined();
    await state.openThread("b");
    expect(state.newRecipient()?.keys).toEqual(["r2"]);
    state.removeContext("r2");
    expect(state.newRecipient()).toBeUndefined();
  });

  it("asks about reading that a provider never had, even when it answered last", async () => {
    const read = run("read", { context: [page("S1", ["Private."])] });
    const built = run("built", { provider: "codex", mode: "build" });
    const draft = emptyDraft({ provider: "codex", mode: "build", text: "Go on" });
    core.threads.set("a", content("a", { runs: [read, built], draft }));
    await state.openThread("a");
    expect(state.newRecipient()).toBeUndefined();
    state.patchDraft({ withReading: true });
    expect(state.newRecipient()?.keys).toEqual(["read", "page:capture-S1"]);
  });

  it("stays with a provider once a conversation has one", async () => {
    core.threads.set("a", content("a"));
    await state.openThread("a");
    state.patchDraft({ text: "Hi" });
    await state.send();
    expect(state.draft().provider).toBe("claude");
  });

  it("offers a helper's report once its lead has finished, and only then", async () => {
    const helper = (patch: object) => ({
      thread: { ...thread("h1"), parentThreadId: "a", parentRunId: "r1" },
      runs: [run("hr", { threadId: "h1", mode: "build", ...patch })],
    });
    core.threads.set("a", content("a", { helpers: [helper({ reported: true })] }));
    await state.openThread("a");
    expect(state.turn().reports).toEqual([]);
    core.threads.set("a", content("a", { helpers: [helper({ reported: false })] }));
    await state.openThread("a");
    expect(state.turn().prompt).toContain("Reply hr");
    state.removeContext("result:hr");
    expect(state.turn().reports).toEqual([]);
  });

  it("tells the agent when the undecided changes are already in its copy", async () => {
    const open = run("b1", { mode: "build", review: "open" });
    const draft = emptyDraft({ mode: "build", text: "More" });
    core.threads.set("a", content("a", { runs: [open], draft }));
    await state.openThread("a");
    expect(state.turn().prompt).toContain("already in your working copy");
    state.carryOn(false);
    expect(state.continuedRun()).toBeUndefined();
    expect(state.turn().prompt).toContain("the project does not contain them");
    state.carryOn(true);
    expect(state.continuedRun()?.id).toBe("b1");
  });

  it("keeps a reply for a note while another conversation is open", async () => {
    core.threads.set("a", content("a", { runs: [run("r1", { target: { ...target } })] }));
    core.threads.set("b", content("b"));
    await state.openThread("a");
    await state.openThread("b");
    expect(state.runById("r1")?.target?.outcome).toBe("open");
    await state.setOutcome("r1", "replaced");
    expect(state.runById("r1")?.target?.outcome).toBe("replaced");
  });

  it("leaves a page that was not sent out of a build made from something else", async () => {
    const draft = emptyDraft({ attachments: [page("S1", ["Unrelated."])] });
    core.threads.set("a", content("a", { draft, thread: { ...thread("a"), origin: "build" } }));
    setSession("talks", "build", "threadId", "a");
    setSession("layout", "build");
    await vi.waitFor(() => expect(state.threadId()).toBe("a"));
    state.prepareBuild([note("n1", "The brief")]);
    expect(state.turn().prompt).not.toContain("Unrelated.");
    expect(state.notice()?.text).toContain("not part of this request");
  });

  it("only prepares a build, for a conversation of Build's own, and starts nothing", async () => {
    state.patchDraft({ text: "About the page" });
    await vi.waitFor(() => expect(state.threadId()).toBe("made"));
    state.prepareBuild([{ kind: "note", id: "n1", title: "Brief", content: "Do it", sources: [] }]);
    expect(state.draft()).toMatchObject({ mode: "ask", attachments: [] });
    setSession("layout", "build");
    await state.startTask();
    expect(state.draft()).toMatchObject({ mode: "build", withReading: false });
    expect(state.draft().attachments).toHaveLength(1);
    expect(called("agent_start")).toHaveLength(0);
  });
});
