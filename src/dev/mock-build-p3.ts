/**
 * Made-up Build conversations for P3 (work timeline, inline approvals, question drawer,
 * plan card, changed files summary, rewind/fork, queued messages, and 300-turn stress).
 * Development only.
 */
import { emit } from "@tauri-apps/api/event";
import type {
  AskedChoices,
  BuildItem,
  BuildStep,
  FileChange,
  MessageQueue,
} from "../lib/commands/build";
import type { ProjectLook } from "../lib/commands/threads";
import type { AgentRun, Thread, ThreadContent, ThreadDraft, ThreadSummary } from "../lib/contracts";
import { type Handlers, id, now, start } from "./mock-tools";

const emptyDraft = (): ThreadDraft => ({
  text: "",
  attachments: [],
  mode: "build",
  provider: "claude",
  model: "sonnet",
  effort: "medium",
  helpers: true,
  helpersAtOnce: null,
  permission: "edits",
  left: [],
  withReading: false,
  place: { kind: "project" },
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
  startedAt: now - 30_000,
  endedAt: now - 25_000,
  ...patch,
});

function makeStressRuns(threadId: string, workspaceId: string): AgentRun[] {
  const runs: AgentRun[] = [];
  const base = now - 300 * 60_000;
  for (let i = 0; i < 300; i += 1) {
    const startAt = base + i * 55_000;
    const steps: BuildItem[] = [];
    // 17 steps per turn = 5,100 steps across 300 turns.
    steps.push(
      step({
        id: `st-${i}-0`,
        what: "thinking",
        name: "Thinking",
        detail: `Checking module ${i + 1} before editing its exports.`,
        startedAt: startAt,
        endedAt: startAt + 1_200,
      }),
    );
    for (let s = 1; s <= 16; s += 1) {
      const what = s % 4 === 0 ? "command" : s % 3 === 0 ? "edit" : "read";
      steps.push(
        step({
          id: `st-${i}-${s}`,
          what,
          name: what === "command" ? "Bash" : what === "edit" ? "Edit" : "Read",
          detail:
            what === "command"
              ? `pnpm test module-${i + 1}`
              : `src/modules/mod-${i + 1}/part-${s}.ts`,
          output: what === "command" ? `PASS src/modules/mod-${i + 1}.test.ts (4 tests)` : null,
          exitCode: what === "command" ? 0 : null,
          files:
            what === "edit"
              ? [{ path: `src/modules/mod-${i + 1}/part-${s}.ts`, added: 6, removed: 2 }]
              : [],
          startedAt: startAt + s * 600,
          endedAt: startAt + (s + 1) * 600,
        }),
      );
    }
    runs.push({
      id: `p3-stress-run-${i + 1}`,
      threadId,
      workspaceId,
      mode: "build",
      provider: "claude",
      model: "sonnet",
      effort: "medium",
      text: `Refactor harbour parser step ${i + 1} and verify unit tests.`,
      context: [],
      earlier: [],
      target: null,
      state: "done",
      message: null,
      transcript: [
        ...steps,
        {
          kind: "text",
          text: `Updated \`src/modules/mod-${i + 1}/part-3.ts\` and ran the suite. All 4 checks pass.`,
        },
      ],
      approvals: [],
      permission: "edits",
      seq: steps.length + 1,
      review: "none",
      reported: true,
      acceptedPaths: [],
      queuedAt: startAt,
      startedAt: startAt,
      endedAt: startAt + 14_000,
      build: {
        place: { kind: "project" },
        checkpoint: true,
        choices: null,
        tokens: {
          input: 2_400,
          output: 320,
          cached: 1_800,
          context: 28_000,
          contextLimit: 200_000,
        },
        changed: [{ path: `src/modules/mod-${i + 1}/part-3.ts`, added: 12, removed: 4 }],
      },
    });
  }
  return runs;
}

export interface P3Preset {
  initialThreadId: string | null;
  handlers: Handlers;
}

export function buildP3Handlers(base: Handlers, workspaceId: string | undefined): P3Preset {
  if (!workspaceId) return { initialThreadId: null, handlers: {} };

  const entries = new Map<string, ThreadContent>();
  const queues = new Map<string, MessageQueue>();

  const register = (
    threadId: string,
    title: string,
    agoMs: number,
    runs: AgentRun[],
    queue?: MessageQueue,
  ) => {
    const thread: Thread = {
      id: threadId,
      workspaceId,
      title,
      temporary: false,
      origin: "build",
      parentThreadId: null,
      parentRunId: null,
      place: { kind: "project" },
      createdAt: now - agoMs - 60_000,
      updatedAt: now - agoMs,
    };
    entries.set(threadId, {
      thread,
      copiedFrom: null,
      broughtFrom: null,
      draft: emptyDraft(),
      runs,
      helpers: [],
    });
    if (queue) queues.set(threadId, queue);
  };

  // 1. Rich completed thread (work rows, folded timer, syntax code, table, file links, changed files, plan card)
  const doneId = "p3-thread-done";
  const changedFiles: FileChange[] = [
    { path: "src/math.ts", added: 14, removed: 2 },
    { path: "test/math.test.ts", added: 26, removed: 10 },
  ];
  const doneRun1: AgentRun = {
    id: "p3-run-done-1",
    threadId: doneId,
    workspaceId,
    mode: "build",
    provider: "claude",
    model: "sonnet",
    effort: "medium",
    text: "Add a clamp helper beside sum that keeps a tide height between two limits, with unit tests.",
    context: [],
    earlier: [],
    target: null,
    state: "done",
    message: null,
    transcript: [
      step({
        id: "s-think-1",
        what: "thinking",
        name: "Thinking",
        detail:
          "The user wants a clamp helper beside sum. I will read package.json, inspect src/math.ts, add clamp with boundary checks, run the tests, and summarise the result.",
        startedAt: now - 55_000,
        endedAt: now - 51_000,
      }),
      {
        kind: "tasks",
        items: [
          { text: "Read package manifest and math module", state: "done" },
          { text: "Add clamp helper to src/math.ts", state: "done" },
          { text: "Run vitest suite and verify edge cases", state: "done" },
        ],
      },
      step({
        id: "s-read-1",
        what: "read",
        name: "Read",
        detail: "package.json",
        output: '{\n  "name": "tide-tables",\n  "scripts": { "test": "vitest run" }\n}',
        startedAt: now - 50_000,
        endedAt: now - 48_000,
      }),
      {
        kind: "text",
        text: "The project has a single math module. I will add a `clamp` helper beside `sum` in `src/math.ts`.",
      },
      step({
        id: "s-edit-1",
        what: "edit",
        name: "Edit",
        detail: "src/math.ts",
        files: [{ path: "src/math.ts", added: 14, removed: 2 }],
        startedAt: now - 46_000,
        endedAt: now - 40_000,
      }),
      step({
        id: "s-cmd-1",
        what: "command",
        name: "Bash",
        detail: "pnpm test test/math.test.ts",
        output:
          "RUN v5.1.2\n\n ✓ test/math.test.ts (12 tests) 18ms\n   ✓ clamps values above maximum\n   ✓ clamps values below minimum\n   ✓ preserves values inside bounds\n\nTest Files  1 passed (1)\n     Tests  12 passed (12)",
        exitCode: 0,
        startedAt: now - 39_000,
        endedAt: now - 30_000,
      }),
      { kind: "compacted", before: 42_600, after: 11_800 },
      {
        kind: "text",
        text: [
          "## Done",
          "",
          "I added `clamp` next to `sum` in `src/math.ts:12` and covered it in `test/math.test.ts`.",
          "",
          "- Reads the manifest first",
          "- Keeps values within `[min, max]` even when bounds arrive swapped",
          "- Streams a clean test result",
          "",
          "```ts",
          "export function clamp(value: number, min: number, max: number): number {",
          "  const low = Math.min(min, max);",
          "  const high = Math.max(min, max);",
          "  return Math.min(Math.max(value, low), high);",
          "}",
          "",
          "clamp(12, 0, 10); // 10",
          "clamp(-3, 0, 10); // 0",
          "```",
          "",
          "| Step | Tool | Result |",
          "| --- | --- | --- |",
          "| Read | `read` | 1 file |",
          "| Edit | `edit` | +14 lines |",
          "| Test | `command` | 12 passed |",
        ].join("\n"),
      },
    ],
    approvals: [],
    permission: "edits",
    seq: 8,
    review: "none",
    reported: true,
    acceptedPaths: [],
    queuedAt: now - 55_000,
    startedAt: now - 55_000,
    endedAt: now - 30_000,
    build: {
      place: { kind: "project" },
      checkpoint: true,
      choices: null,
      tokens: { input: 3_200, output: 480, cached: 2_100, context: 14_200, contextLimit: 200_000 },
      changed: changedFiles,
    },
  };
  const doneRun2: AgentRun = {
    id: "p3-run-done-2",
    threadId: doneId,
    workspaceId,
    mode: "build",
    provider: "claude",
    model: "sonnet",
    effort: "medium",
    text: "Before changing the chart renderer, outline a short plan for adding datum lines, spring and neap markers, and responsive axis labels without breaking narrow panes.\nKeep the existing public function signatures intact.\nVerify contrast in both light and dark themes.\nAvoid adding any third-party charting library.\nList the files you expect to touch.\nKeep the diff under 200 lines.\nInclude a quick rollback check.\nAdd a test for midnight crossings.",
    context: [],
    earlier: [doneRun1.id],
    target: null,
    state: "done",
    message: null,
    transcript: [
      step({
        id: "s-plan-read",
        what: "read",
        name: "Read",
        detail: "src/chart.ts",
        startedAt: now - 20_000,
        endedAt: now - 16_000,
      }),
      {
        kind: "plan",
        text: [
          "### Chart datum and label update",
          "",
          "1. **Datum line** in `src/chart.ts:44` using hairline opacity so grid noise stays low.",
          "2. **Spring / neap markers** computed once in `src/tide.ts` and passed as quiet annotations.",
          "3. **Responsive axis labels** switching from 2-hour to 6-hour ticks below `420px`.",
          "4. **Theme contrast** verified with Nagi tokens (`--ink-2`, `--line`) in both themes.",
          "5. **Midnight crossing test** added to `test/chart.test.ts`.",
          "",
          "```ts",
          "export interface ChartOptions {",
          "  width: number;",
          "  showDatum?: boolean;",
          "}",
          "```",
          "",
          "No third-party dependencies are required. Expected diff is ~140 lines across three files.",
        ].join("\n"),
      },
      {
        kind: "text",
        text: "Here is the plan. Reply when you want me to implement it.",
      },
    ],
    approvals: [],
    permission: "edits",
    seq: 3,
    review: "none",
    reported: true,
    acceptedPaths: [],
    queuedAt: now - 22_000,
    startedAt: now - 22_000,
    endedAt: now - 11_000,
    build: {
      place: { kind: "project" },
      checkpoint: true,
      choices: null,
      tokens: { input: 4_100, output: 310, cached: 3_000, context: 18_400, contextLimit: 200_000 },
      changed: null,
    },
  };
  register(doneId, "Add clamp helper with tests", 30_000, [doneRun1, doneRun2]);

  // 2. Live working thread with inline approval card + queued message
  const approvalId = "p3-thread-approval";
  const approvalRun: AgentRun = {
    id: "p3-run-approval-1",
    threadId: approvalId,
    workspaceId,
    mode: "build",
    provider: "claude",
    model: "sonnet",
    effort: "medium",
    text: "Add a function that keeps a height between two limits, with tests.",
    context: [],
    earlier: [],
    target: null,
    state: "waiting",
    message: null,
    transcript: [
      step({
        id: "a-think",
        what: "thinking",
        name: "Thinking",
        detail:
          "The user wants a short tour. I will read the manifest, add a small helper, run the tests, and then summarise what changed.",
        startedAt: Date.now() - 12_000,
        endedAt: Date.now() - 9_000,
      }),
      {
        kind: "tasks",
        items: [
          { text: "Read package.json", state: "done" },
          { text: "Add a clamp helper", state: "doing" },
          { text: "Run the test suite", state: "open" },
        ],
      },
      step({
        id: "a-read",
        what: "read",
        name: "Read",
        detail: "tide-tables/package.json",
        output: '{\n  "name": "tide-tables",\n  "version": "0.4.0"\n}',
        startedAt: Date.now() - 8_500,
        endedAt: Date.now() - 7_200,
      }),
      {
        kind: "text",
        text: "The project has a single math module. I will add a `clamp` helper beside `sum`.",
      },
      step({
        id: "a-edit",
        what: "edit",
        name: "Edit",
        detail: "tide-tables/src/math.ts",
        state: "running",
        startedAt: Date.now() - 6_000,
        endedAt: null,
      }),
    ],
    approvals: [
      {
        requestId: "p3-ask-edit",
        name: "Edit",
        detail: "tide-tables/src/math.ts",
        answer: null,
        askedAt: Date.now() - 3_000,
        said: null,
      },
    ],
    permission: "all",
    seq: 5,
    review: "none",
    reported: true,
    acceptedPaths: [],
    queuedAt: Date.now() - 12_000,
    startedAt: Date.now() - 12_000,
    endedAt: null,
    build: {
      place: { kind: "project" },
      checkpoint: true,
      choices: null,
      tokens: null,
      changed: null,
    },
  };
  register(approvalId, "Clamp height between two limits", 5_000, [approvalRun], {
    held: false,
    messages: [
      {
        id: "p3-q-1",
        threadId: approvalId,
        text: "Then update the read me with an example of clamp.",
        context: [],
        mode: "build",
        queuedAt: Date.now() - 2_000,
      },
    ],
  });

  // 3. Multi-choice QuestionDrawer thread
  const questionId = "p3-thread-question";
  const choices: AskedChoices = {
    requestId: "p3-choice-1",
    questions: [
      {
        id: "layout",
        title: "Chart style",
        text: "How should the daily tide curve be drawn in narrow panes?",
        many: false,
        options: [
          { label: "Smooth canvas curve (Recommended)", note: "Best legibility at 380px width" },
          { label: "Stepped hourly bars", note: "Highlights exact hourly readings" },
          { label: "Compact table only", note: "No chart, smallest footprint" },
        ],
      },
      {
        id: "markers",
        title: "Markers",
        text: "Which markers should appear on the curve?",
        many: true,
        options: [
          { label: "High and low water times", note: "Shown above each peak and trough" },
          { label: "Current time hairline", note: "Subtle vertical line for now" },
          { label: "Mean sea level datum", note: "Horizontal hairline at 0m" },
        ],
      },
    ],
  };
  const questionRun: AgentRun = {
    id: "p3-run-question-1",
    threadId: questionId,
    workspaceId,
    mode: "build",
    provider: "claude",
    model: "sonnet",
    effort: "medium",
    text: "Draw the tides of one day as a chart.",
    context: [],
    earlier: [],
    target: null,
    state: "waiting",
    message: null,
    transcript: [
      step({
        id: "q-read",
        what: "read",
        name: "Read",
        detail: "src/tide.ts",
        startedAt: Date.now() - 18_000,
        endedAt: Date.now() - 14_000,
      }),
      step({
        id: "q-ask",
        what: "tool",
        name: "Input requested",
        detail: "Waiting for your choice on chart style and markers",
        state: "running",
        startedAt: Date.now() - 14_000,
        endedAt: null,
      }),
    ],
    approvals: [],
    permission: "edits",
    seq: 2,
    review: "none",
    reported: true,
    acceptedPaths: [],
    queuedAt: Date.now() - 20_000,
    startedAt: Date.now() - 20_000,
    endedAt: null,
    build: {
      place: { kind: "project" },
      checkpoint: true,
      choices,
      tokens: null,
      changed: null,
    },
  };
  register(questionId, "Choose a chart for the tides", 10_000, [questionRun]);

  // 4. Optional 300-turn / 5,000-step stress thread (?p3=stress)
  const stressId = "p3-thread-stress";
  if (start.get("p3") === "stress") {
    register(
      stressId,
      "Long refactor session (300 turns)",
      1_000,
      makeStressRuns(stressId, workspaceId),
    );
  }

  const preset = start.get("p3");
  const initialThreadId =
    preset === "done"
      ? doneId
      : preset === "approval"
        ? approvalId
        : preset === "question"
          ? questionId
          : preset === "stress"
            ? stressId
            : null;

  const summaryOf = (c: ThreadContent): ThreadSummary => {
    const latest = c.runs.at(-1);
    return {
      ...c.thread,
      state: latest?.state ?? null,
      needsAnswer: c.runs.some((r) => r.approvals.some((q) => q.answer === null)),
      helpersActive: 0,
      reviewOpen: c.runs.some((r) => r.review === "open"),
      asks: Boolean(latest?.build?.choices),
      activeAt: Math.max(c.thread.updatedAt, latest?.endedAt ?? 0),
      pinned: false,
      settled: false,
      archived: false,
      unread: false,
      mode: latest?.mode ?? "build",
      provider: latest?.provider ?? "claude",
      model: latest?.model ?? "sonnet",
      branch: "nagi/harbour-names",
      helpers: 0,
      workingStartedAt:
        latest && (latest.state === "running" || latest.state === "waiting")
          ? (latest.startedAt ?? latest.queuedAt)
          : null,
    };
  };

  const findEntryByRun = (runId: string) =>
    [...entries.values()].find((c) => c.runs.some((r) => r.id === runId));

  const baseOpen = base.thread_open;
  const baseList = base.thread_list;
  const baseRail = base.rail_load;
  const baseRespond = base.agent_respond;

  return {
    initialThreadId,
    handlers: {
      thread_open: (args) => {
        const own = entries.get(args.threadId);
        if (own) return own;
        return baseOpen?.(args) as ThreadContent;
      },
      thread_list: (args) => {
        const list = (baseList?.(args) as ThreadSummary[] | undefined) ?? [];
        const own = [...entries.values()]
          .filter((c) => c.thread.workspaceId === args.workspaceId)
          .map(summaryOf);
        return [...own, ...list];
      },
      rail_load: () => {
        const raw = baseRail?.(undefined as never) as {
          projects: ProjectLook[];
          threads: ThreadSummary[];
        };
        const own = [...entries.values()].map(summaryOf);
        return { ...raw, threads: [...own, ...raw.threads] };
      },
      agent_respond: (args) => {
        const own = findEntryByRun(args.runId);
        if (!own) return baseRespond?.(args) ?? null;
        const r = own.runs.find((x) => x.id === args.runId);
        const q = r?.approvals.find((a) => a.requestId === args.requestId);
        if (r && q) {
          q.answer = args.allow ? "allowed" : "refused";
          q.said = args.said ?? null;
          r.state = "done";
          r.endedAt = Date.now();
          for (const it of r.transcript) {
            if (it.kind === "step" && it.state === "running") {
              it.state = args.allow ? "done" : "failed";
              it.endedAt = Date.now();
            }
          }
          r.transcript.push({
            kind: "text",
            text: args.allow
              ? "Approved and applied the edit to `src/math.ts`."
              : `Stopped before editing.${args.said ? ` Noted: ${args.said}` : ""}`,
          });
          if (args.allow && r.build) {
            r.build.changed = [{ path: "src/math.ts", added: 10, removed: 0 }];
          }
          void emit("thread:changed", {
            workspaceId: own.thread.workspaceId,
            threadId: own.thread.id,
          });
        }
        return null;
      },
      run_choose: ({ runId, requestId, answers }) => {
        const own = findEntryByRun(runId);
        if (!own) return null;
        const r = own.runs.find((x) => x.id === runId);
        if (r?.build?.choices?.requestId === requestId) {
          r.build.choices = null;
          r.state = "done";
          r.endedAt = Date.now();
          const summary = Object.entries(answers)
            .map(([k, v]) => `- **${k}**: ${v.join(", ")}`)
            .join("\n");
          r.transcript.push({
            kind: "text",
            text: `Got it. Using your choices:\n\n${summary}`,
          });
          void emit("thread:changed", {
            workspaceId: own.thread.workspaceId,
            threadId: own.thread.id,
          });
        }
        return null;
      },
      thread_rewind: ({ runId }) => {
        const own = findEntryByRun(runId);
        if (!own) return { text: "", context: [] };
        const at = own.runs.findIndex((r) => r.id === runId);
        const target = own.runs[at];
        if (!target) return { text: "", context: [] };
        own.runs.splice(at);
        own.thread.updatedAt = Date.now();
        void emit("thread:changed", {
          workspaceId: own.thread.workspaceId,
          threadId: own.thread.id,
        });
        return { text: target.text, context: structuredClone(target.context) };
      },
      thread_fork: ({ runId }) => {
        const own = findEntryByRun(runId);
        if (!own) throw { code: "not_found", message: "That message no longer exists." };
        const at = own.runs.findIndex((r) => r.id === runId);
        const forkedId = id("thread");
        const sliced = structuredClone(own.runs.slice(0, at + 1)).map((r) => ({
          ...r,
          id: id("run"),
          threadId: forkedId,
        }));
        register(forkedId, `${own.thread.title} (fork)`, 0, sliced);
        const created = entries.get(forkedId)?.thread as Thread;
        void emit("thread:changed", { workspaceId: created.workspaceId, threadId: created.id });
        return created;
      },
      queue_list: ({ threadId }) => queues.get(threadId) ?? { held: false, messages: [] },
      queue_remove: ({ id: msgId }) => {
        for (const [tid, q] of queues) {
          const next = q.messages.filter((m) => m.id !== msgId);
          if (next.length !== q.messages.length) {
            const updated = { ...q, messages: next };
            queues.set(tid, updated);
            void emit("queue:changed", { threadId: tid });
            return updated;
          }
        }
        return { held: false, messages: [] };
      },
      queue_send_now: ({ id: msgId }) => {
        for (const [tid, q] of queues) {
          const hit = q.messages.find((m) => m.id === msgId);
          if (hit) {
            const updated = { ...q, messages: q.messages.filter((m) => m.id !== msgId) };
            queues.set(tid, updated);
            void emit("queue:changed", { threadId: tid });
            return updated;
          }
        }
        return { held: false, messages: [] };
      },
    },
  };
}
