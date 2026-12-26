// @vitest-environment jsdom
/** You Time in the whole window: tabs of its own, and work that goes on behind it. */
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRun, Origin, ThreadSummary } from "../../lib/contracts";
import { browsing, core, fillWindow, harbour, layOut } from "./fake-core";

vi.mock("../../lib/ipc", async (original) =>
  (await import("./fake-core")).fakeIpc(original as never),
);

const { default: App } = await import("../../App");
await Promise.all([import("../conversation/Conversation"), import("../notebook/Notebook")]);
const { closeWorkspace, flushSession, openWorkspace, session, setSession, workspace } =
  await import("../../lib/app-state");
const { background, inShort } = await import("./you-time");
const { normalizeSession } = await import("../../lib/session");

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

const button = (name: string | RegExp) => screen.getByRole("button", { name });

/** A conversation of the project that is at work. */
function atWork(title: string, origin: Origin): string {
  const { thread, runs } = core.thread(harbour.id, title, origin);
  runs.push({
    ...{ id: `run-${thread.id}`, threadId: thread.id, workspaceId: harbour.id, mode: "build" },
    ...{ state: "running", text: title, context: [], earlier: [], target: null, seq: 0 },
    ...{ provider: "claude", model: null, message: null, approvals: [], review: "none" },
    ...{ transcript: [], acceptedPaths: [], reported: false, queuedAt: 1, startedAt: 1 },
    endedAt: null,
  } as unknown as AgentRun);
  return thread.id;
}

async function open() {
  fillWindow(1440);
  render(() => <App panes={{}} />);
  await waitFor(() => expect(core.named("settings_load")).toHaveLength(1));
  await openWorkspace(harbour);
  await screen.findByRole("button", { name: "More" });
}
async function enter() {
  fireEvent.click(button("You Time"));
  await waitFor(() => expect(session.youTime).toEqual({ from: harbour.id }));
}

beforeEach(() => {
  core.reset();
  layOut(() => 0);
});
afterEach(async () => {
  cleanup();
  setSession({ layout: "browse", youTime: null });
  await closeWorkspace();
});

describe("You Time", () => {
  it("has tabs of its own and nothing of the project, and leads back to it", async () => {
    await open();
    await enter();
    expect(workspace()?.id).toBe(browsing.id);
    expect(screen.getByRole("heading", { name: "You Time" })).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: "Layout" })).toBeNull();
    expect(button("In the background: All quiet")).toBeTruthy();
    await flushSession();
    const saved = core.named("session_save").at(-1);
    expect(saved).toMatchObject({
      workspaceId: browsing.id,
      state: { youTime: { from: harbour.id } },
    });

    fireEvent.click(button("Back to Harbour tides"));
    await waitFor(() => expect(workspace()?.id).toBe(harbour.id));
    expect(session.youTime).toBeNull();
    expect(screen.queryByRole("button", { name: /In the background/ })).toBeNull();
    expect(core.named("session_save").at(-1)).toMatchObject({ state: { youTime: null } });
  });

  it("shows what works elsewhere, step by step, and goes to it", async () => {
    const id = atWork("Add the sill times", "build");
    await open();
    await enter();
    fireEvent.click(await screen.findByRole("button", { name: "In the background: 1 running" }));
    const list = within(screen.getByRole("dialog", { name: "In the background" }));
    expect(list.getByRole("heading", { name: "Running" })).toBeTruthy();
    expect(list.getByText("Harbour tides: Working")).toBeTruthy();
    core.emit("agent:event", {
      ...{ runId: `run-${id}`, threadId: id, at: 2, seq: 1 },
      ...{ kind: "tool", name: "Edit", detail: "index.html" },
    });
    await list.findByText("Harbour tides: Editing index.html");

    fireEvent.click(list.getByRole("button", { name: /Add the sill times/ }));
    await waitFor(() => expect(workspace()?.id).toBe(harbour.id));
    await waitFor(() => expect(session.layout).toBe("build"));
    await waitFor(() => expect(session.talks.build.threadId).toBe(id));
    expect(session.youTime).toBeNull();
    // It was looked at, never stopped.
    expect(core.named("agent_cancel")).toHaveLength(0);
  });

  it("says in the corner, and not over the page, that something ended", async () => {
    const id = atWork("Why tides differ", "research");
    await open();
    await enter();
    await screen.findByRole("button", { name: "In the background: 1 running" });
    core.answer(id, "The moon.");
    await screen.findByRole("button", { name: "In the background: All quiet" });
    await new Promise((done) => setTimeout(done, 400));
    expect(screen.queryByText(/Finished: Why tides differ/)).toBeNull();
  });

  it("shows who is at work in every other mode too, and nothing when nobody is", async () => {
    await open();
    expect(screen.queryByRole("button", { name: /In the background/ })).toBeNull();
    const id = atWork("Add the sill times", "build");
    core.emit("agent:event", {
      ...{ runId: `run-${id}`, threadId: id, at: 1, seq: 0 },
      ...{ kind: "state", state: "running", message: null, review: "none" },
    } as never);
    for (const layout of ["browse", "research", "build"] as const) {
      setSession("layout", layout);
      const all = await screen.findAllByRole("button", { name: "In the background: 1 running" });
      expect(all).toHaveLength(1);
    }
    expect(session.youTime).toBeNull();
  });
});

const thread = (patch: Partial<ThreadSummary>) =>
  ({
    ...{ id: "t", state: "done", needsAnswer: false, helpersActive: 0, reviewOpen: false },
    ...{ asks: false, activeAt: 1, unread: false, archived: false, ...patch },
  }) as ThreadSummary;

describe("the list", () => {
  it("puts what waits first and leaves out what was read", () => {
    const all = background([
      thread({ id: "read" }),
      thread({ id: "old review", reviewOpen: true }),
      thread({ id: "new", unread: true }),
      thread({ id: "works", state: "running" }),
      thread({ id: "asks", state: "waiting" }),
    ]);
    expect(all.needs.map((t) => t.id)).toEqual(["asks"]);
    expect(all.running.map((t) => t.id)).toEqual(["works"]);
    expect(all.finished.map((t) => t.id)).toEqual(["new"]);
    expect(inShort(all)).toBe("1 needs you");
    expect(inShort({ ...all, needs: [] })).toBe("1 running");
    const none = { needs: [], running: [], stopped: [], finished: [] };
    expect(inShort({ ...none, finished: all.finished })).toBe("1 finished");
    expect(inShort(none)).toBe("All quiet");
    // What failed is not called finished.
    const failed = background([thread({ state: "failed", unread: true })]);
    expect(failed.finished).toEqual([]);
    expect(inShort(failed)).toBe("1 stopped");
  });

  it("comes back after a restart, and only as what it can be", () => {
    const saved = { version: 1, layout: "build", youTime: { from: 7 } } as never;
    expect(normalizeSession(saved)).toMatchObject({ layout: "browse", youTime: { from: null } });
    expect(normalizeSession({ version: 1 }).youTime).toBeNull();
  });
});
