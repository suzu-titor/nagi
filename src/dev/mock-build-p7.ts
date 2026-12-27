/** Made-up scheduled tasks and usage. ?tasks=none shows the page before there are any. Development only. */
import type { ScheduledTask } from "../lib/commands/tasks";
import type { UsageCount, UsageLimits } from "../lib/commands/usage";
import { type Handlers, HOUR, id, missing, now, start } from "./mock-tools";

const at = (days: number, hour: number, minute = 0) => {
  const day = new Date(now);
  day.setDate(day.getDate() + days);
  return day.setHours(hour, minute, 0, 0);
};

const limits = (): UsageLimits[] => [
  {
    ...{ provider: "claude", plan: "max", reason: null, readAt: Date.now() },
    windows: [
      { kind: "session", minutes: 300, models: null, used: 73.3, resetsAt: now + 2 * HOUR },
      { kind: "week", minutes: 10_080, models: null, used: 41, resetsAt: at(4, 7) },
      { kind: "week", minutes: 10_080, models: "Fable", used: 94, resetsAt: at(4, 7) },
    ],
  },
  {
    ...{ provider: "codex", plan: "plus", reason: null, readAt: Date.now() },
    windows: [
      { kind: "session", minutes: 300, models: null, used: 100, resetsAt: now + HOUR },
      { kind: "week", minutes: 10_080, models: null, used: 0.4, resetsAt: at(6, 13) },
    ],
  },
  {
    ...{ provider: "grok", plan: null, windows: [], readAt: Date.now() },
    reason: "Grok doesn't tell other programs how much of its plan is used.",
  },
];

/** The same numbers each time, with quiet weekends. */
function counts(days: number, workspaceId: string): UsageCount[] {
  const kinds = [
    ["claude", "sonnet", workspaceId, 1],
    ["claude", "opus", workspaceId, 0.4],
    ["codex", null, "elsewhere", 0.6],
    ["grok", null, workspaceId, 0.15],
  ] as const;
  return Array.from({ length: days }, (_, i) => {
    const date = new Date(at(-i, 12));
    const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    const much = [0, 6].includes(date.getDay()) ? 0.2 : 1 + Math.sin(i * 1.7) * 0.6;
    return kinds.flatMap(([provider, model, project, share]): UsageCount[] => {
      const messages = Math.round(much * share * 9);
      const told = provider !== "grok";
      return messages === 0
        ? []
        : [
            {
              ...{ day, provider, model, workspaceId: project, messages },
              input: told ? messages * 21_000 : 0,
              output: told ? messages * 4_300 : 0,
              cached: told ? messages * 260_000 : 0,
              unknown: told ? 0 : messages,
              took: messages * 260_000,
            },
          ];
    });
  }).flat();
}

export function buildP7Handlers(workspaceId: string | undefined): Handlers {
  const task = (patch: Partial<ScheduledTask>): ScheduledTask => ({
    id: id("task"),
    workspaceId: workspaceId ?? "",
    title: "",
    text: "",
    ...{ provider: "claude", model: null, effort: null, fast: false },
    ...{ permission: null, place: null, sameThread: false, paused: false },
    when: { kind: "days", time: "09:00", days: [1] },
    ...{ nextAt: null, missedAt: null, waitsUntil: null, last: null },
    ...patch,
  });
  let tasks: ScheduledTask[] =
    !workspaceId || start.get("tasks") === "none"
      ? []
      : [
          task({
            title: "Look for outdated packages",
            text: "Look for outdated packages and known problems in them. Update what is safe, run the tests, and tell me what is left.",
            nextAt: at(3, 9),
            missedAt: at(-1, 9),
            last: { at: at(-8, 9), state: "done", message: null, threadId: "p3-thread-done" },
          }),
          task({
            title: "Fetch the new tide tables",
            text: "Fetch this month's tide tables and rebuild the lookup file.",
            when: { kind: "every", minutes: 360 },
            nextAt: now + 2 * HOUR,
            last: { at: now - 40_000, state: "running", message: null, threadId: "p3-thread-done" },
          }),
          task({
            title: "Check the harbour names against the register",
            text: "Compare src/names.ts with the register and list what differs.",
            when: { kind: "days", time: "17:30", days: [2, 4] },
            nextAt: at(2, 17, 30),
            waitsUntil: now + 3 * HOUR,
            last: {
              at: at(-2, 17, 30),
              state: "failed",
              message: "Commit the files in this project first, so a worktree has a start.",
              threadId: null,
            },
          }),
          task({
            title: "Tidy the old branches",
            text: "Delete branches that are merged.",
            when: { kind: "days", time: "08:00", days: [1, 2, 3, 4, 5] },
            paused: true,
            nextAt: at(1, 8),
          }),
        ];
  const change = (which: string, patch: Partial<ScheduledTask>) => {
    const found = tasks.find((t) => t.id === which) ?? missing();
    const next = { ...found, ...patch };
    tasks = tasks.map((t) => (t.id === which ? next : t));
    return next;
  };
  return {
    usage_limits: () => limits(),
    usage_counts: ({ days }) => counts(days, workspaceId ?? ""),
    task_list: () => tasks,
    task_save: ({ plan }) => {
      const title = plan.title || (plan.text.split("\n")[0] ?? "");
      if (plan.id) return change(plan.id, { ...plan, id: plan.id, title });
      const made = task({ ...plan, id: id("task"), title, nextAt: now + 20 * HOUR });
      tasks = [...tasks, made];
      return made;
    },
    task_pause: ({ id: which, paused }) => change(which, { paused }),
    task_run: ({ id: which }) =>
      change(which, {
        missedAt: null,
        last: { at: Date.now(), state: "running", message: null, threadId: "p3-thread-done" },
      }),
    task_skip: ({ id: which }) => change(which, { missedAt: null }),
    task_delete: ({ id: which }) => {
      tasks = tasks.filter((t) => t.id !== which);
      return null;
    },
  };
}
