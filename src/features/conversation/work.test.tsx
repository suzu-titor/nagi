// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AskedChoices, BuildStep } from "../../lib/commands/build";
import type { AgentProvider, AgentRun, ThreadContent, Workspace } from "../../lib/contracts";
import { applyBuild, endBuild } from "./build-events";
import { draft, run } from "./fixtures";
import { groupLine, lasted, rowsOf, stepLine } from "./rows";

const core = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  threads: new Map<string, ThreadContent>(),
  queue: { held: false, messages: [] as unknown[] },
}));

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  on: async () => () => {},
  call: async (name: string, args: Record<string, unknown>) => {
    core.calls.push([name, structuredClone(args ?? {})]);
    if (name === "thread_open") return structuredClone(core.threads.get(args.threadId as string));
    if (name === "thread_list") return [];
    if (name === "queue_list") return structuredClone(core.queue);
    if (name === "thread_rewind") return { text: "Restored prompt", context: [] };
    if (name === "thread_fork") {
      const forked: ThreadContent = {
        thread: {
          id: "forked-1",
          workspaceId: "w1",
          title: "Forked thread",
          temporary: false,
          origin: "build",
          parentThreadId: null,
          parentRunId: null,
          createdAt: 1,
          updatedAt: 2,
        },
        copiedFrom: null,
        broughtFrom: null,
        draft: draft({ mode: "build" }),
        runs: [],
        helpers: [],
      };
      core.threads.set("forked-1", forked);
      return forked.thread;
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
HTMLDialogElement.prototype.showModal ??= function showModal() {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function close() {
  this.removeAttribute("open");
};

const { setSession, setWorkspace } = await import("../../lib/app-state");
const state = await import("./state");
const { Conversation } = await import("./Conversation");
const { Reply } = await import("./Reply");
const { QuestionDrawer } = await import("./QuestionDrawer");
const { PlanCard } = await import("./PlanCard");

const provider = (id: AgentProvider["id"]): AgentProvider => ({
  id,
  name: id,
  available: true,
  version: "1",
  reason: null,
  models: [],
  readingReason: null,
  helpersReason: null,
  asksEdits: true,
  efforts: [],
});

const step = (
  patch: Partial<BuildStep> & Pick<BuildStep, "id" | "what" | "name" | "detail">,
): BuildStep => ({
  kind: "step",
  parent: null,
  state: "done",
  output: null,
  cut: false,
  exitCode: null,
  files: [],
  startedAt: 1_000,
  endedAt: 5_000,
  ...patch,
});

const surface = {
  compact: false,
  pageId: null,
  onOpenUrl: () => {},
  onTrust: () => {},
  onSaveToNotebook: async () => true,
  onBuild: () => {},
  onPreview: () => {},
};

const openThreadContent = async (id: string, runs: AgentRun[]) => {
  const content: ThreadContent = {
    thread: {
      id,
      workspaceId: "w1",
      title: "Build test",
      temporary: false,
      origin: "build",
      parentThreadId: null,
      parentRunId: null,
      place: { kind: "project" },
      createdAt: 1_000,
      updatedAt: 2_000,
    },
    copiedFrom: null,
    broughtFrom: null,
    draft: draft({ mode: "build" }),
    runs,
    helpers: [],
  };
  core.threads.set(id, content);
  await state.openThread(id);
};

beforeEach(async () => {
  core.calls.length = 0;
  core.threads.clear();
  core.queue = { held: false, messages: [] };
  setSession("layout", "build");
  setWorkspace({ id: "w1", name: "Tides", path: "C:/Projects/tides", trusted: true } as Workspace);
  state.setProviders([provider("claude")]);
  await state.newThread();
  core.calls.length = 0;
});

afterEach(cleanup);

describe("build events and row grouping", () => {
  it("updates steps in place, replaces tasks/plans, and closes open steps on end", () => {
    const r = run("r1", { mode: "build", state: "running", endedAt: null, transcript: [] });
    applyBuild(r, {
      kind: "item",
      item: step({
        id: "s1",
        what: "command",
        name: "Bash",
        detail: "pnpm test",
        state: "running",
      }),
    });
    applyBuild(r, {
      kind: "item",
      item: step({
        id: "s1",
        what: "command",
        name: "Bash",
        detail: "pnpm test",
        state: "running",
        output: "PASS",
      }),
    });
    expect(r.transcript).toHaveLength(1);
    expect((r.transcript[0] as BuildStep).output).toBe("PASS");

    applyBuild(r, {
      kind: "item",
      item: { kind: "tasks", items: [{ text: "A", state: "doing" }] },
    });
    applyBuild(r, { kind: "item", item: { kind: "tasks", items: [{ text: "A", state: "done" }] } });
    expect(r.transcript.filter((i) => i.kind === "tasks")).toHaveLength(1);

    const asked: AskedChoices = {
      requestId: "c1",
      questions: [
        { id: "q1", title: "Q", text: "Pick", options: [{ label: "A", note: "" }], many: false },
      ],
    };
    applyBuild(r, { kind: "choices", asked });
    expect(r.build?.choices?.requestId).toBe("c1");

    r.state = "done";
    endBuild(r, 9_000);
    expect(r.build?.choices).toBeNull();
    expect((r.transcript[0] as BuildStep).state).toBe("done");
  });

  it("groups finished steps, keeps live/failed/thinking separate, and formats lines", () => {
    const items = [
      step({ id: "t1", what: "thinking", name: "Thinking", detail: "Plan the edit." }),
      step({ id: "e1", what: "edit", name: "Edit", detail: "src/math.ts" }),
      step({ id: "c1", what: "command", name: "Bash", detail: "pnpm test" }),
      step({ id: "c2", what: "command", name: "Bash", detail: "pnpm lint", state: "running" }),
      { kind: "text" as const, text: "All done." },
    ];
    const rows = rowsOf(items, false);
    expect(rows.work.map((r) => r.kind)).toEqual(["step", "group", "step"]);
    expect(rows.answer.map((r) => r.kind)).toEqual(["text"]);
    expect(groupLine([items[1] as BuildStep, items[2] as BuildStep])).toBe(
      "Changed 1 file and ran 1 command",
    );
    expect(stepLine(items[0] as BuildStep)).toEqual({ verb: "", detail: "Plan the edit." });
    expect(lasted(24_000)).toBe("24s");
    expect(lasted(64_000)).toBe("1m 4s");
  });
});

describe("Build timeline, cards, drawer, find and rewind", () => {
  it("folds work into Worked for 25s, opens step output and Open diff, and renders legacy tools", () => {
    const diffs: string[] = [];
    const r = run("r-build", {
      mode: "build",
      startedAt: 10_000,
      endedAt: 35_000,
      transcript: [
        step({ id: "s1", what: "thinking", name: "Thinking", detail: "Checking bounds." }),
        {
          kind: "tasks",
          items: [
            { text: "Read module", state: "done" },
            { text: "Run tests", state: "done" },
          ],
        },
        step({
          id: "s2",
          what: "command",
          name: "Bash",
          detail: "pnpm test",
          output: "12 passed",
          exitCode: 0,
        }),
        { kind: "text", text: "Finished adding clamp." },
      ],
    });
    render(() => <Reply run={r} build onOpenUrl={() => {}} onOpenDiff={(id) => diffs.push(id)} />);

    // Folded by default once finished.
    const head = screen.getByRole("button", { name: /Worked for 25s/ });
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("12 passed")).toBeNull();

    // Opening shows steps and tasks; opening command step shows output and exit code.
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Tasks 2\/2/ }));
    expect(screen.getByText("Read module")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Ran pnpm test/ }));
    expect(screen.getByText("12 passed")).toBeTruthy();
    expect(screen.getByText("exit 0")).toBeTruthy();

    // Legacy build with only tool + text items still renders cleanly.
    cleanup();
    const legacy = run("r-old", {
      mode: "build",
      startedAt: 1_000,
      endedAt: 8_000,
      transcript: [
        { kind: "tool", name: "Read", detail: "src/tide.ts" },
        { kind: "text", text: "Fixed it." },
      ],
    });
    render(() => <Reply run={legacy} build onOpenUrl={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /Worked for 7s/ }));
    expect(screen.getByText(/src\/tide\.ts/)).toBeTruthy();
  });

  it("answers multi-step QuestionDrawer with number keys and submits via run_choose", async () => {
    const asked: AskedChoices = {
      requestId: "req-q",
      questions: [
        {
          id: "q1",
          title: "Style",
          text: "Pick a style",
          many: false,
          options: [
            { label: "Curve", note: "Smooth" },
            { label: "Bars", note: "Hourly" },
          ],
        },
        {
          id: "q2",
          title: "Extras",
          text: "Pick extras",
          many: true,
          options: [
            { label: "Datum", note: "" },
            { label: "Peaks", note: "" },
          ],
        },
      ],
    };
    render(() => <QuestionDrawer runId="r1" asked={asked} />);
    expect(screen.getByText("1 of 2")).toBeTruthy();

    // Press "1" to select Curve, then click Next.
    fireEvent.keyDown(window, { key: "1" });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("2 of 2")).toBeTruthy();

    // Select both checkboxes with keys 1 and 2, then Submit.
    fireEvent.keyDown(window, { key: "1" });
    fireEvent.keyDown(window, { key: "2" });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    await waitFor(() => {
      const call = core.calls.find(([n]) => n === "run_choose");
      expect(call?.[1]).toEqual({
        runId: "r1",
        requestId: "req-q",
        answers: { q1: ["Curve"], q2: ["Datum", "Peaks"] },
      });
    });
  });

  it("expands and copies a PlanCard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const longPlan = `# Plan\n\n${"Step details for the tide renderer. ".repeat(30)}`;
    render(() => <PlanCard plan={{ kind: "plan", text: longPlan }} onOpenUrl={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    expect(screen.getByRole("button", { name: "Collapse" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(longPlan));
  });

  it("shows changed files with Review & Undo, asks once on Edit from here, forks, and finds in thread", async () => {
    const r1 = run("r1", {
      mode: "build",
      text: "Add clamp helper",
      startedAt: 10_000,
      endedAt: 22_000,
      transcript: [{ kind: "text", text: "Added clamp to src/math.ts." }],
      build: {
        place: { kind: "project" },
        checkpoint: true,
        choices: null,
        tokens: null,
        changed: [
          { path: "src/math.ts", added: 14, removed: 2 },
          { path: "test/math.test.ts", added: 26, removed: 10 },
        ],
      },
    });
    const r2 = run("r2", {
      mode: "build",
      text: "Check edge cases for clamp",
      startedAt: 25_000,
      endedAt: 31_000,
      transcript: [{ kind: "text", text: "Edge cases verified." }],
      build: {
        place: { kind: "project" },
        checkpoint: true,
        choices: null,
        tokens: null,
        changed: null,
      },
    });
    await openThreadContent("t-build", [r1, r2]);
    const { container } = render(() => <Conversation {...surface} build />);

    // Changed files summary
    expect(screen.getByText("Changed 2 files")).toBeTruthy();
    expect(screen.getByText("+40")).toBeTruthy();
    expect(screen.getByText("-12")).toBeTruthy();

    // Find in thread via Ctrl+F
    fireEvent.keyDown(container.querySelector(".cv") as HTMLElement, { key: "f", ctrlKey: true });
    const search = screen.getByRole("searchbox", { name: "Find in conversation" });
    fireEvent.input(search, { target: { value: "clamp" } });
    expect(screen.getByText("1 of 3")).toBeTruthy();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(screen.getByText("2 of 3")).toBeTruthy();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(screen.queryByRole("searchbox", { name: "Find in conversation" })).toBeNull();

    // Undo asks once whether files go back too
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByText(/Should the project files go back/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Revert files and edit" }));
    await waitFor(() =>
      expect(core.calls.find(([n]) => n === "thread_rewind")?.[1]).toEqual({
        runId: "r1",
        files: true,
      }),
    );

    // Fork from here
    await openThreadContent("t-fork", [r1]);
    fireEvent.click(screen.getByRole("button", { name: "Fork from here" }));
    await waitFor(() =>
      expect(core.calls.find(([n]) => n === "thread_fork")?.[1]).toEqual({ runId: "r1" }),
    );
  });

  it("stays smooth with 300 turns and 5,100 steps via sliding window", async () => {
    const many: AgentRun[] = [];
    for (let i = 0; i < 300; i += 1) {
      const steps = Array.from({ length: 17 }, (_, s) =>
        step({
          id: `m-${i}-${s}`,
          what: s === 0 ? "thinking" : s % 3 === 0 ? "command" : "read",
          name: s % 3 === 0 ? "Bash" : "Read",
          detail: `src/mod-${i}/file-${s}.ts`,
        }),
      );
      many.push(
        run(`run-${i}`, {
          mode: "build",
          text: `Refactor module ${i + 1}`,
          startedAt: i * 10_000,
          endedAt: i * 10_000 + 4_000,
          transcript: [...steps, { kind: "text", text: `Updated module ${i + 1}.` }],
          build: {
            place: { kind: "project" },
            checkpoint: true,
            choices: null,
            tokens: null,
            changed: null,
          },
        }),
      );
    }
    await openThreadContent("t-stress", many);
    const t0 = performance.now();
    const { container } = render(() => <Conversation {...surface} build />);
    const elapsed = performance.now() - t0;

    // Only a bounded window of turns is mounted at once.
    const mounted = container.querySelectorAll(".cv-run").length;
    expect(mounted).toBeLessThanOrEqual(30);
    expect(mounted).toBeGreaterThanOrEqual(16);
    expect(elapsed).toBeLessThan(4_000);

    // Jumping to Turn 1 via TurnMarks slides the window without mounting all 300.
    const marks = container.querySelectorAll<HTMLButtonElement>(".wk-mark");
    expect(marks.length).toBeGreaterThanOrEqual(10);
    fireEvent.click(marks[0] as HTMLButtonElement);
    await waitFor(() =>
      expect(container.querySelector('.cv-run[data-run-id="run-0"]')).toBeTruthy(),
    );
    expect(container.querySelectorAll(".cv-run").length).toBeLessThanOrEqual(30);
  });
});
