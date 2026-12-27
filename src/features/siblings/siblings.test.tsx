// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JobResult } from "../../lib/commands/beside";
import type { AgentProvider, Settings, ThreadContent, Workspace } from "../../lib/contracts";
import { AI } from "../../lib/prefs/ai";
import { MenuHost, ToastHost } from "../../ui";
import { draft, run } from "../conversation/fixtures";

const core = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  threads: new Map<string, unknown>(),
  list: [] as Record<string, unknown>[],
  results: [] as unknown[],
  stayed: [] as string[],
  branches: [] as unknown[],
  refuses: null as null | ((name: string, args: Record<string, unknown>) => boolean),
}));
vi.mock("../../lib/ipc", async (original) => {
  const real = await original<typeof import("../../lib/ipc")>();
  return {
    ...real,
    on: async () => () => {},
    call: async (name: string, args: Record<string, unknown> = {}) => {
      core.calls.push([name, structuredClone(args)]);
      if (core.refuses?.(name, args)) throw new real.AppError("invalid", "It was refused.");
      if (name === "thread_open") return structuredClone(core.threads.get(args.threadId as string));
      if (name === "thread_list") return structuredClone(core.list);
      if (name === "rail_load") return { projects: [], threads: [] };
      if (name === "thread_create") return thread("made");
      if (name === "git_branches") return core.branches;
      if (name === "agent_start") {
        const id = args.threadId as string;
        const begun = run(`run-${id}`, { mode: "build", state: "running", threadId: id });
        core.threads.set(id, content(id, [{ ...begun, text: args.text as string }]));
        return begun.id;
      }
      if (name === "job_begin") {
        const more = Array.from({ length: args.more as number }, (_, i) => thread(`more-${i}`));
        return [thread(args.threadId as string), ...more];
      }
      if (name === "job_results") return structuredClone(core.results);
      if (name === "job_choose") return { stayed: core.stayed };
      if (name === "agent_cancel") {
        for (const t of core.list) if (t.id === "b") t.state = "cancelled";
      }
      return null;
    },
  };
});
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollTo = () => {};
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
};

const thread = (id: string, job: string | null = null) => ({
  ...{ id, workspaceId: "w1", title: "Clamp", temporary: false, origin: "build", job },
  createdAt: id === "a" ? 1 : 2,
});
const content = (id: string, runs: unknown[] = [], job: string | null = null) =>
  ({
    ...{ thread: thread(id, job), draft: draft({ mode: "build" }), runs, helpers: [] },
  }) as unknown as ThreadContent;
const provider = (id: AgentProvider["id"], name: string): AgentProvider => ({
  ...{ id, name, available: true, version: "1", reason: null, readingReason: null },
  ...{ helpersReason: id === "codex" ? "It has none." : null, asksEdits: true, efforts: [] },
  models: id === "codex" ? [] : ["Big", "Small", "Third", "Fourth"].map((n) => model(n)),
});
const model = (name: string) => ({ id: name.toLowerCase(), name, efforts: [] });

const { setSession, setSettings, setWorkspace, setWorkspaces } = await import(
  "../../lib/app-state"
);
const state = await import("../conversation/state");
const { Conversation } = await import("../conversation/Conversation");
const { placeNow } = await import("../conversation/place");
const { others } = await import("./pick");

const named = (name: string) => core.calls.filter(([n]) => n === name).map(([, args]) => args);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const show = () =>
  render(() => (
    <>
      <Conversation
        {...{ compact: false, pageId: null, onOpenUrl: () => {}, onTrust: () => {} }}
        {...{ onSaveToNotebook: async () => true, onBuild: () => {}, onPreview: () => {} }}
      />
      <MenuHost />
      <ToastHost />
    </>
  ));
const pick = async (...names: string[]) => {
  fireEvent.click(await screen.findByRole("button", { name: /^Model: / }));
  for (const name of names) fireEvent.click(button(name), { shiftKey: true, detail: 1 });
};
const write = (text: string) => {
  const box = screen.getByRole("textbox", { name: "What should change?" });
  fireEvent.input(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter" });
};

beforeEach(async () => {
  cleanup();
  Object.assign(core, { list: [], results: [], stayed: [], refuses: null });
  core.branches = [{ name: "main", current: true, remote: false, usedIn: null, at: 1 }];
  core.threads.clear();
  const project = { id: "w1", name: "Tides", path: "C:/tides", trusted: true } as Workspace;
  setSettings({ ai: { ...AI, buildProvider: "claude", buildModel: "big" } } as Settings);
  setWorkspaces([project]);
  setSession("layout", "build");
  setWorkspace(project);
  setSession("talks", "build", {
    ...{ threadId: null, provider: null, model: null, effort: null },
  });
  state.setProviders([provider("claude", "Claude"), provider("codex", "Codex")]);
  await state.showWorkspace();
  await state.newThread();
  core.calls.length = 0;
});

describe("one message for several models", () => {
  it("gives it to each, in a worktree of its own", async () => {
    show();
    await waitFor(() => expect(named("git_branches").length).toBeGreaterThan(0));
    await pick("Small");
    expect(button("Model: Claude, Big and Small")).toBeTruthy();
    expect(placeNow().kind).toBe("worktree");
    // Everything but a worktree is out of reach for now.
    fireEvent.click(button(/^Where it works: A new worktree each/));
    expect((button(/^Project folder/) as HTMLButtonElement).disabled).toBe(true);

    write("Clamp the heights");
    await waitFor(() => expect(named("agent_start")).toHaveLength(2));
    expect(named("job_begin")).toEqual([{ threadId: "made", more: 1 }]);
    const [first, second] = named("agent_start");
    expect(first).toMatchObject({ threadId: "made", model: "big", text: "Clamp the heights" });
    expect(second).toMatchObject({ threadId: "more-0", model: "small", provider: "claude" });
    expect(second?.prompt).toBe(first?.prompt);
    expect(named("thread_set_place")).toMatchObject([{ place: { kind: "worktree" } }]);
    expect(others()).toEqual([]);
    // What is written there next is for the same model.
    await waitFor(() =>
      expect(named("thread_save_draft")).toContainEqual({
        threadId: "more-0",
        draft: expect.objectContaining({ model: "small", mode: "build", text: "" }),
      }),
    );
  });

  it("takes one off again, and a plain click chooses only that one", async () => {
    show();
    await waitFor(() => expect(named("git_branches").length).toBeGreaterThan(0));
    await pick("Small", "Third", "Fourth");
    expect(others()).toHaveLength(3);
    fireEvent.click(button("Its own default model"), { shiftKey: true });
    expect(others()).toHaveLength(3);
    expect(await screen.findByText(/4 models can work/)).toBeTruthy();
    // The one that was chosen first goes, and the next takes its place.
    fireEvent.click(button("Leave Big out"));
    expect(state.chosenModel()).toBe("small");
    expect(others().map((o) => o.model)).toEqual(["third", "fourth"]);
    fireEvent.click(button("Third"), { detail: 1 });
    expect(others()).toEqual([]);
    expect(state.chosenModel()).toBe("third");
  });

  it("says that it needs Git, and what became of a message that one refused", async () => {
    core.branches = [];
    const { unmount } = show();
    await waitFor(() => expect(named("git_branches").length).toBeGreaterThan(0));
    await pick("Small");
    expect(others()).toEqual([]);
    expect(await screen.findByText(/does not use Git yet/)).toBeTruthy();
    unmount();

    core.branches = [{ name: "main", current: true, remote: false, usedIn: null, at: 1 }];
    core.refuses = (name, args) => name === "agent_start" && args.threadId === "more-0";
    show();
    await waitFor(() => expect(named("git_branches").length).toBeGreaterThan(1));
    await pick("Small");
    write("Clamp the heights");
    expect(await screen.findByText("Small could not begin. It was refused.")).toBeTruthy();
    expect(named("thread_save_draft")).toContainEqual({
      threadId: "more-0",
      draft: expect.objectContaining({ text: "Clamp the heights", model: "small" }),
    });
  });
});

describe("comparing", () => {
  const summary = (id: string, model: string, state: string) => ({
    ...{ ...thread(id, "a"), provider: "claude", model, state, archived: false, unread: false },
  });
  const result = (id: string, model: string, state: string): JobResult =>
    ({
      ...{ thread: thread(id, "a"), runId: `r-${id}`, provider: "claude", model, state },
      ...{ message: null, said: `${model} is through.`, startedAt: 1_000, endedAt: 63_000 },
      files: [{ path: "a.ts", added: 3, removed: 1 }],
      ...{ diff: "", cut: false },
    }) as unknown as JobResult;
  const open = async () => {
    core.threads.set("a", content("a", [run("r-a", { mode: "build", threadId: "a" })], "a"));
    core.threads.set("b", content("b", [run("r-b", { mode: "build", threadId: "b" })], "a"));
    core.list = [summary("b", "small", "running"), summary("a", "big", "done")];
    core.results = [result("a", "big", "done"), result("b", "small", "running")];
    await state.refreshList();
    await state.openThread("a");
    show();
  };

  it("leads from one to the other", async () => {
    await open();
    const strip = screen.getByRole("navigation", { name: "The same task" });
    const ones = within(strip).getAllByRole("button");
    expect(ones.map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      ...["Big, Finished", "Small, Working", "Compare"],
    ]);
    expect(ones[0]?.getAttribute("aria-current")).toBe("page");
    fireEvent.click(ones[1] as HTMLElement);
    await waitFor(() => expect(state.threadId()).toBe("b"));
  });

  it("shows what each made, stops the others and puts them away", async () => {
    await open();
    fireEvent.click(button("Compare"));
    const big = await screen.findByRole("region", { name: "Big" });
    expect(big.textContent).toContain("1m 2s");
    expect(big.textContent).toContain("1 file +3 −1");
    expect(big.textContent).toContain("big is through.");
    fireEvent.click(within(big).getByRole("button", { name: "Use this one" }));
    expect(await screen.findByText(/Small is still working/)).toBeTruthy();
    core.calls.length = 0;
    fireEvent.click(button("Tidy the others away"));
    expect(await screen.findByText("The others are in the archive")).toBeTruthy();
    const order = core.calls.map(([name]) => name);
    expect(named("agent_cancel")).toEqual([{ runId: "r-b" }]);
    expect(named("job_choose")).toEqual([{ threadId: "a", tidy: true }]);
    expect(order.indexOf("agent_cancel")).toBeLessThan(order.indexOf("job_choose"));
    expect(screen.queryByRole("region", { name: "Big" })).toBeNull();
  });

  it("keeps the others when asked to, and stops nothing", async () => {
    await open();
    fireEvent.click(button("Compare"));
    const small = await screen.findByRole("region", { name: "Small" });
    fireEvent.click(within(small).getByRole("button", { name: "Use this one" }));
    core.calls.length = 0;
    fireEvent.click(button("Keep the others"));
    await waitFor(() => expect(named("job_choose")).toEqual([{ threadId: "b", tidy: false }]));
    expect(named("agent_cancel")).toEqual([]);
    await waitFor(() => expect(state.threadId()).toBe("b"));
  });
});
