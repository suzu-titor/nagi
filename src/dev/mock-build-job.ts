/** Made-up results of one task given to three models, with `&job=1`. Development only. */
import type { JobResult } from "../lib/commands/beside";
import type { ThreadContent, ThreadSummary } from "../lib/contracts";
import type { Handlers } from "./mock-tools";

const diffOf = (path: string, lines: string[]) =>
  [
    ...[`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`],
    ...[
      `@@ -1,2 +1,${lines.length + 2} @@`,
      " export const sum = (a: number, b: number) => a + b;",
    ],
    ...[...lines.map((l) => `+${l}`), " ", ""],
  ].join("\n");
const CLAMP = [
  "export function clamp(height: number, low: number, high: number): number {",
  "  if (low > high) throw new RangeError('The limits are the wrong way round.');",
  "  return Math.min(Math.max(height, low), high);",
  "}",
];
const MADE = [
  {
    ...{ provider: "claude" as const, model: "sonnet", state: "done" as const, took: 83 },
    said: "`clamp` stands beside `sum` in `src/math.ts` and refuses limits that are the wrong way round. All **6 tests** pass.",
    files: { "src/math.ts": CLAMP, "test/math.test.ts": ["test('clamps', () => {});"] },
  },
  {
    ...{ provider: "claude" as const, model: "opus", state: "done" as const, took: 141 },
    said: "I added `clamp` and used it in the chart and in the table, so that both draw a storm surge the same way.\n\n- `src/math.ts` has the function\n- `src/chart.ts` and `src/table.ts` call it",
    files: { "src/math.ts": CLAMP, "src/chart.ts": ["clamp(1);"], "src/table.ts": ["clamp(2);"] },
  },
  {
    ...{ provider: "codex" as const, model: null, state: "running" as const, took: 0 },
    ...{ said: "I am reading the chart first.", files: {} },
  },
];

export function jobHandlers(base: Handlers, first: string | null): Handlers {
  if (!first || !new URLSearchParams(location.search).has("job")) return {};
  let tied: string | null = "job-1";
  let archived = false;
  const ids = [first, "job-opus", "job-codex"];
  const summary = (from: ThreadSummary, i: number): ThreadSummary => {
    const { provider, model, state } = MADE[i] as (typeof MADE)[number];
    const of = { id: ids[i] as string, job: tied, provider, model, state };
    return { ...from, ...of, archived: archived && i > 0, createdAt: from.createdAt + i };
  };
  const all = (list: ThreadSummary[]) =>
    list.flatMap((t) => (t.id === first ? ids.map((_, i) => summary(t, i)) : [t]));
  const content = (id: string) => {
    const own = structuredClone(
      base.thread_open?.({ threadId: first, workspaceId: "" }) as ThreadContent,
    );
    Object.assign(own.thread, { id, job: tied });
    return own;
  };
  return {
    thread_open: (args) =>
      ids.includes(args.threadId)
        ? content(args.threadId)
        : (base.thread_open?.(args) as ThreadContent),
    thread_list: (args) => all(base.thread_list?.(args) as ThreadSummary[]),
    rail_load: () => {
      const rail = base.rail_load?.(undefined as never) as {
        projects: never[];
        threads: ThreadSummary[];
      };
      return { ...rail, threads: all(rail.threads) };
    },
    job_results: () =>
      MADE.map((made, i): JobResult => {
        const files = Object.entries(made.files);
        return {
          ...{ thread: content(ids[i] as string).thread, runId: `job-run-${i}`, message: null },
          ...{ provider: made.provider, model: made.model, state: made.state, said: made.said },
          ...{ startedAt: 1_000, endedAt: made.took ? 1_000 + made.took * 1_000 : null },
          files: files.map(([path, lines]) => ({ path, added: lines.length, removed: 0 })),
          diff: files.map(([path, lines]) => diffOf(path, lines)).join(""),
          cut: false,
        };
      }),
    job_choose: ({ tidy }) => {
      tied = null;
      archived = tidy;
      return { stayed: [] };
    },
    agent_cancel: () => {
      Object.assign(MADE[2] as object, { state: "cancelled" });
      return null;
    },
  };
}
