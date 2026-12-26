/** Browse, Research and Build each come back to a conversation of their own. */
import { reconcile } from "solid-js/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProvider, Origin, ThreadContent, Workspace } from "../../lib/contracts";
import { defaultSession } from "../../lib/session";
import { draft as emptyDraft, run } from "./fixtures";

type Args = Record<string, unknown>;
const core = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  threads: new Map<string, unknown>(),
  made: 0,
}));
vi.mock("../../lib/ipc", async (original) => {
  const actual = await original<typeof import("../../lib/ipc")>();
  return {
    ...actual,
    on: async () => () => {},
    call: async (name: string, args: Args) => {
      core.calls.push([name, structuredClone(args)]);
      if (name === "thread_list") return [];
      if (name === "thread_open") {
        const found = core.threads.get(args.threadId as string);
        if (!found) throw new actual.AppError("not_found", "Gone.");
        return structuredClone(found);
      }
      if (name === "thread_create") {
        core.made += 1;
        const made = content(`made-${core.made}`, args.origin as Origin);
        core.threads.set(made.thread.id, made);
        return structuredClone(made.thread);
      }
      if (name === "thread_save_draft") {
        Object.assign(core.threads.get(args.threadId as string) ?? {}, { draft: args.draft });
      }
      return name.endsWith("_start") ? "run-new" : null;
    },
  };
});

const { session, setSession, setWorkspace } = await import("../../lib/app-state");
const state = await import("./state");

const content = (id: string, origin: Origin | null, patch: Partial<ThreadContent> = {}) => ({
  thread: {
    ...{ id, workspaceId: "w1", title: id, temporary: false, origin },
    ...{ parentThreadId: null, parentRunId: null, createdAt: 1, updatedAt: 1 },
  },
  ...{ draft: emptyDraft(), runs: [run(`${id}-run`, { threadId: id })], helpers: [] },
  broughtFrom: null,
  copiedFrom: null,
  ...patch,
});
const put = (id: string, origin: Origin | null, patch: Partial<ThreadContent> = {}) =>
  core.threads.set(id, content(id, origin, patch));
const named = (name: string) => core.calls.filter(([n]) => n === name).map(([, args]) => args);
const shows = (id: string | null) => vi.waitFor(() => expect(state.threadId()).toBe(id));
const last = () => [
  session.talks.browse.threadId,
  session.talks.research.threadId,
  session.talks.build.threadId,
];
const provider = (id: AgentProvider["id"]) =>
  ({
    ...{ id, name: id, available: true, version: "1", reason: null, readingReason: null },
    ...{ helpersReason: null, asksEdits: true, efforts: ["low", "high"] },
    models: [{ id: "big", name: "Big", efforts: ["low", "high"] }],
  }) as AgentProvider;

beforeEach(async () => {
  core.threads.clear();
  core.made = 0;
  setSession(reconcile(defaultSession()));
  setWorkspace({ id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace);
  state.setProviders([provider("claude"), provider("codex")]);
  await state.showWorkspace();
  core.calls.length = 0;
});

describe("each mode comes back to its own conversation", () => {
  it("never shows the one from another mode, and writes nothing into it", async () => {
    put("page", "browse");
    put("work", "build");
    setSession("talks", "build", "threadId", "work");
    await state.openThread("page");
    setSession("layout", "build");
    await shows("work");
    setSession("layout", "research");
    await shows(null);
    setSession("layout", "browse");
    await shows("page");
    await state.flushDraft();
    expect(last()).toEqual(["page", null, "work"]);
    expect(named("thread_save_draft")).toEqual([]);
    expect(named("thread_create")).toEqual([]);
  });

  it("makes a new conversation in the mode it is written in", async () => {
    state.patchDraft({ text: "About this page" });
    await shows("made-1");
    setSession("layout", "build");
    await shows(null);
    expect(state.draft()).toMatchObject({ text: "", mode: "build" });
    state.patchDraft({ text: "Change this" });
    await shows("made-2");
    expect(named("thread_create").map((a) => a.origin)).toEqual(["browse", "build"]);
    setSession("layout", "browse");
    await shows("made-1");
    expect(state.draft().text).toBe("About this page");
  });

  it("keeps an unsent beginning apart from the other modes", async () => {
    // A command alone makes no conversation, so it stays where it was typed.
    state.patchDraft({ text: "/new" });
    setSession("layout", "build");
    expect(state.draft().text).toBe("");
    setSession("layout", "browse");
    expect(state.draft().text).toBe("/new");
  });

  it("only has a visitor when one from another mode is opened there", async () => {
    put("page", "browse");
    put("work", "build");
    await state.openThread("page");
    setSession("layout", "build");
    await state.openThread("work");
    await state.openThread("page");
    expect(state.threadId()).toBe("page");
    expect(last()).toEqual(["page", null, "work"]);
    expect(named("thread_set_origin")).toEqual([]);
  });

  it("goes on anywhere with one that nobody has filed", async () => {
    put("old", null);
    setSession("layout", "build");
    await state.openThread("old");
    expect(last()).toEqual([null, null, "old"]);
  });

  it("remembers the choices of each mode for its next conversation", async () => {
    state.choose({ provider: "codex", model: "big", effort: "high" });
    await state.newThread();
    expect(state.draft()).toMatchObject({ provider: "codex", model: "big", effort: "high" });
    setSession("layout", "build");
    await state.newThread();
    expect(state.draft()).toMatchObject({ provider: null, model: null, effort: null });
  });

  it("comes back to all of them after a restart", async () => {
    put("page", "browse");
    put("cited", "research");
    setSession("talks", "browse", "threadId", "page");
    setSession("talks", "research", "threadId", "cited");
    await state.showWorkspace();
    expect(state.threadId()).toBe("page");
    setSession("layout", "research");
    await shows("cited");
  });

  it("forgets one that is gone, and one that was filed elsewhere meanwhile", async () => {
    put("moved", "research");
    setSession("talks", "browse", "threadId", "gone");
    setSession("talks", "build", "threadId", "moved");
    await state.showWorkspace();
    expect(state.threadId()).toBeNull();
    setSession("layout", "build");
    await vi.waitFor(() => expect(last()).toEqual([null, null, null]));
    await shows(null);
  });

  it("follows the person when they file the one that is open", async () => {
    put("page", "browse");
    await state.openThread("page");
    const thread = { ...content("page", "build").thread };
    state.filed(thread);
    // It stays on screen, and Browse does not come back to it.
    expect(state.threadId()).toBe("page");
    expect(state.conversation.open?.thread.origin).toBe("build");
    expect(last()).toEqual([null, null, null]);
  });

  it("ignores an old answer when the person has gone on to another mode", async () => {
    put("page", "browse");
    put("work", "build");
    setSession("talks", "build", "threadId", "work");
    const opening = state.openThread("page");
    setSession("layout", "build");
    await opening;
    await shows("work");
    expect(session.talks.build.threadId).toBe("work");
  });
});

describe("rights belong to the message, not to the mode", () => {
  it.each(["browse", "research"] as const)(
    "a conversation from %s starts in Ask in Build, and goes back to it after building",
    async (origin) => {
      put("page", origin);
      setSession("layout", "build");
      await state.openThread("page");
      expect(state.draft().mode).toBe("ask");
      state.patchDraft({ text: "Why is this?" });
      await state.send();
      expect(named("ask_start")).toHaveLength(1);
      expect(named("agent_start")).toEqual([]);

      state.patchDraft({ mode: "build", text: "Now change it" });
      await state.send();
      expect(named("agent_start")).toHaveLength(1);
      expect(state.draft().mode).toBe("ask");
    },
  );

  it("one of Build's own goes on building", async () => {
    setSession("layout", "build");
    state.patchDraft({ text: "Change it" });
    await shows("made-1");
    await state.send();
    expect(named("agent_start")).toHaveLength(1);
    expect(state.draft().mode).toBe("build");
  });

  it("a task from elsewhere gets a conversation of its own in Build", async () => {
    put("page", "browse");
    put("work", "build");
    setSession("talks", "build", "threadId", "work");
    await state.openThread("page");
    state.prepareBuild([{ kind: "note", id: "n1", title: "Brief", content: "Do it", sources: [] }]);
    setSession("layout", "build");
    await state.startTask();
    await shows("made-1");
    expect(named("thread_create")).toEqual([{ workspaceId: "w1", origin: "build" }]);
    expect(state.draft()).toMatchObject({ mode: "build", attachments: [{ id: "n1" }] });
    await state.flushDraft();
    const written = named("thread_save_draft").map((a) => a.threadId);
    expect(written).not.toContain("page");
    expect(written).not.toContain("work");
    expect(named("agent_start")).toEqual([]);
  });

  it("Build from this on a Browse visitor open in Build creates a Build conversation instead of mutating the visitor", async () => {
    put("page", "browse");
    setSession("layout", "build");
    await state.openThread("page");
    expect(state.draft().mode).toBe("ask");
    state.prepareBuild([{ kind: "note", id: "n2", title: "Brief", content: "Do it", sources: [] }]);
    // Visitor stays untouched in Ask until startTask makes a new Build thread.
    expect(state.draft().mode).toBe("ask");
    await state.startTask();
    await shows("made-1");
    expect(named("thread_create")).toEqual([{ workspaceId: "w1", origin: "build" }]);
    expect(state.draft()).toMatchObject({ mode: "build", attachments: [{ id: "n2" }] });
    await state.flushDraft();
    expect(named("thread_save_draft").map((a) => a.threadId)).not.toContain("page");
  });

  it("an earlier unfiled conversation returns to Ask after one Build message", async () => {
    put("old", null);
    setSession("layout", "build");
    await state.openThread("old");
    expect(state.draft().mode).toBe("ask");
    state.patchDraft({ mode: "build", text: "One edit" });
    await state.send();
    expect(named("agent_start")).toHaveLength(1);
    expect(state.draft().mode).toBe("ask");
  });
});
