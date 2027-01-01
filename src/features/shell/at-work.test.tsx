// @vitest-environment jsdom
/** Work that goes on behind another project or mode: seen from there, answered there, and back. */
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
import type { AgentRun, OpenQuestion, Origin, ThreadSummary } from "../../lib/contracts";
import { bench, browsing, core, desk, fillWindow, harbour, layOut } from "./fake-core";

vi.mock("../../lib/ipc", async (original) =>
  (await import("./fake-core")).fakeIpc(original as never),
);

const { default: App } = await import("../../App");
await Promise.all([import("../conversation/Conversation"), import("../notebook/Notebook")]);
const { closeWorkspace, openWorkspace, session, setSession, workspace } = await import(
  "../../lib/app-state"
);
const { background, dismiss, inShort } = await import("./at-work");

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

const button = (name: string | RegExp) => screen.getByRole("button", { name });

/** A conversation that is at work, in Harbour tides if nothing else is said. */
function atWork(title: string, origin: Origin, workspaceId = harbour.id): string {
  const { thread, runs } = core.thread(workspaceId, title, origin);
  runs.push({
    ...{ id: `run-${thread.id}`, threadId: thread.id, workspaceId, mode: "build" },
    ...{ state: "running", text: title, context: [], earlier: [], target: null, seq: 0 },
    ...{ provider: "claude", model: null, message: null, approvals: [], review: "none" },
    ...{ transcript: [], acceptedPaths: [], reported: false, queuedAt: 1, startedAt: 1 },
    endedAt: null,
  } as unknown as AgentRun);
  return thread.id;
}

async function open(place = harbour) {
  fillWindow(1440);
  render(() => <App panes={{}} />);
  await waitFor(() => expect(core.named("settings_load")).toHaveLength(1));
  await openWorkspace(place);
  await screen.findByRole("button", { name: "More" });
}
const inMode = async (name: string, id: string) => {
  fireEvent.click(button(new RegExp(`^${name}`)));
  await waitFor(() => expect(workspace()?.id).toBe(id));
};
const list = () => within(screen.getByRole("dialog", { name: "In the background" }));

beforeEach(() => {
  core.reset();
  layOut(() => 0);
});
afterEach(async () => {
  cleanup();
  setSession({ layout: "browse" });
  await closeWorkspace();
});

describe("work in another mode", () => {
  it("is shown step by step, and there is a way there and back", async () => {
    const id = atWork("Add the sill times", "build");
    await open();
    await inMode("Study", desk.id);
    // Said at the mode it is in, and in the corner.
    await screen.findByRole("button", { name: "Work, 1 running" });
    fireEvent.click(await screen.findByRole("button", { name: "In the background: 1 running" }));
    expect(list().getByRole("heading", { name: "Running" })).toBeTruthy();
    expect(list().getByText("Harbour tides: Working")).toBeTruthy();
    core.emit("agent:event", {
      ...{ runId: `run-${id}`, threadId: id, at: 2, seq: 1 },
      ...{ kind: "tool", name: "Edit", detail: "index.html" },
    });
    await list().findByText("Harbour tides: Editing index.html");

    fireEvent.click(list().getByRole("button", { name: /Add the sill times/ }));
    await waitFor(() => expect(workspace()?.id).toBe(harbour.id));
    await waitFor(() => expect(session.layout).toBe("build"));
    await waitFor(() => expect(session.talks.build.threadId).toBe(id));
    // It was looked at, never stopped.
    expect(core.named("agent_cancel")).toHaveLength(0);

    fireEvent.click(await screen.findByRole("button", { name: "In the background: 1 running" }));
    fireEvent.click(list().getByRole("button", { name: "Back to Study" }));
    await waitFor(() => expect(workspace()?.id).toBe(desk.id));
    expect(session.layout).toBe("browse");
  });

  it("is listed when it belongs to a mode and to no project in it", async () => {
    atWork("Plan the reading week", "research", desk.id);
    atWork("Order the lamps", "browse", bench.id);
    await open(browsing);
    await screen.findByRole("button", { name: "Study, 1 running" });
    fireEvent.click(await screen.findByRole("button", { name: "In the background: 2 running" }));
    expect(list().getByText("Study: Working")).toBeTruthy();
    expect(list().getByText("Work: Working")).toBeTruthy();
  });

  it("is allowed or refused without leaving", async () => {
    const id = atWork("Add the sill times", "build");
    const question: OpenQuestion = {
      ...{ runId: `run-${id}`, threadId: id, workspaceId: harbour.id, requestId: "r1" },
      ...{ title: "Add the sill times", helper: null, name: "Bash", detail: "npm test" },
      ...{ askedAt: 1 },
    };
    await open(desk);
    core.answers.agent_questions = [question];
    core.emit("agent:event", {
      ...{ runId: question.runId, threadId: id, at: 1, seq: 1 },
      ...{ kind: "approval", requestId: "r1", name: "Bash", detail: "npm test" },
    } as never);
    const card = within(await screen.findByRole("dialog", { name: "A build needs you" }));
    // It can't be answered by a click that was meant for something else.
    await new Promise((done) => setTimeout(done, 560));
    fireEvent.click(card.getByRole("button", { name: "Allow once" }));
    await waitFor(() =>
      expect(core.named("agent_respond")).toMatchObject([{ requestId: "r1", allow: true }]),
    );
    expect(workspace()?.id).toBe(desk.id);
  });

  it("counts what Build's own service does, and leads there", async () => {
    const one = { workspaceId: harbour.id, settled: false, createdAt: 1, updatedAt: 2 };
    core.answers.t3_here = true;
    core.answers.t3_threads = [
      { ...one, id: "a", title: "Add the sill times", state: "working", unread: false },
      { ...one, id: "b", title: "Move the chart", state: "question", unread: false },
      { ...one, id: "c", title: "Fix the axis", state: "failed", unread: true },
      { ...one, id: "d", title: "Read long ago", state: "done", unread: false },
    ];
    await open(desk);
    await screen.findByRole("button", { name: "Work, 1 needs you" });
    fireEvent.click(await screen.findByRole("button", { name: "In the background: 1 needs you" }));
    expect(list().getByText("Harbour tides: Has a question")).toBeTruthy();
    expect(list().getByText("Harbour tides: Working")).toBeTruthy();
    expect(list().getByText("Harbour tides: Failed")).toBeTruthy();
    expect(list().queryByText("Read long ago")).toBeNull();
    fireEvent.click(list().getByRole("button", { name: /Move the chart/ }));
    await waitFor(() => expect(workspace()?.id).toBe(harbour.id));
    await waitFor(() => expect(session.layout).toBe("build"));
    await waitFor(() => expect(core.named("t3_go")).toContainEqual({ threadId: "b" }));
  });

  it("says in the corner, and not over the page, that something ended", async () => {
    const id = atWork("Why tides differ", "research");
    await open(browsing);
    await screen.findByRole("button", { name: "In the background: 1 running" });
    core.answer(id, "The moon.");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "In the background: 1 running" })).toBeNull(),
    );
    await new Promise((done) => setTimeout(done, 400));
    expect(screen.queryByText(/Finished: Why tides differ/)).toBeNull();
  });

  it("is shown in Browse, Research and Build alike, and nothing is when all is quiet", async () => {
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

  it("lets go of what was put away, until there is more to say", () => {
    const ended = thread({ id: "put away", unread: true, activeAt: 5 });
    const stopped = thread({ id: "stopped", state: "failed", unread: true, activeAt: 5 });
    dismiss([ended, stopped]);
    expect(inShort(background([ended, stopped]))).toBe("All quiet");
    // It is remembered, and the conversation itself stays unread.
    expect(localStorage.getItem("nagi.dismissed")).toContain("put away");
    expect(ended.unread).toBe(true);
    expect(background([{ ...ended, activeAt: 6 }]).finished).toHaveLength(1);
    // What needs a yes or no cannot be missed.
    const asks = thread({ id: "put away", state: "waiting", activeAt: 5 });
    expect(background([asks]).needs).toHaveLength(1);
  });
});
