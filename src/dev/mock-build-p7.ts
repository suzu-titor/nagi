/** Made-up scheduled tasks. ?tasks=none shows the page before there are any. Development only. */
import type { ScheduledTask } from "../lib/commands/tasks";
import { type Handlers, HOUR, id, missing, now, start } from "./mock-tools";

const at = (days: number, hour: number, minute = 0) => {
  const day = new Date(now);
  day.setDate(day.getDate() + days);
  return day.setHours(hour, minute, 0, 0);
};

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
