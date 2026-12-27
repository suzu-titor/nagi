/** The scheduled tasks, and the one being written. */
import { createSignal } from "solid-js";
import { settings, workspace, workspaces } from "../../lib/app-state";
import type { ScheduledTask, TaskPlan, TaskWhen } from "../../lib/commands/tasks";
import { AppError, call, on } from "../../lib/ipc";
import { isMain } from "../../lib/windows";
import { dismissToast, showToast } from "../../ui";
import { providers } from "../conversation/state";
import { closeSettings, openSettings } from "../settings/state";
import { isBrowsing } from "../shell/workspaces";
import { nagiInFront } from "../windows/sight";

const [tasks, setTasks] = createSignal<ScheduledTask[] | null>(null);
const [editing, setEditing] = createSignal<TaskPlan | null>(null);

export { editing, setEditing, tasks };

export const projects = () => workspaces().filter((w) => !isBrowsing(w));
export const missed = () => (tasks() ?? []).filter((t) => t.missedAt !== null);
let offered = () => false;
export const showTasks = () => {
  // The page says the same, and stays.
  if (offered()) dismissToast();
  openSettings("tasks");
};

const problem = (e: unknown) =>
  showToast(e instanceof AppError ? e.message : "That didn't work. Try again.", { error: true });

export async function loadTasks(): Promise<void> {
  setTasks(await call("task_list"));
}
/** Does something to a task and shows how it is afterwards. */
export async function act(work: () => Promise<unknown>): Promise<void> {
  await work().catch(problem);
  await loadTasks().catch(() => {});
}
export const runNow = (task: ScheduledTask) => act(() => call("task_run", { id: task.id }));

const NINE = "09:00";
/** A new task, with what a build started by hand would have. */
export function write(start: { title?: string; text?: string; when?: TaskWhen } = {}): void {
  const here = workspace();
  const project = here && !isBrowsing(here) ? here : projects().find((p) => p.trusted);
  const ai = settings()?.ai;
  const usual =
    providers()?.find((p) => p.id === ai?.buildProvider && p.available) ??
    providers()?.find((p) => p.available);
  const chosen = usual?.id === ai?.buildProvider;
  setEditing({
    ...{ id: null, title: start.title ?? "", text: start.text ?? "" },
    workspaceId: project?.id ?? projects()[0]?.id ?? "",
    provider: usual?.id ?? "claude",
    model: chosen ? (ai?.buildModel ?? null) : null,
    effort: null,
    fast: false,
    ...{ permission: null, place: null, sameThread: false },
    when: start.when ?? { kind: "days", time: NINE, days: [1, 2, 3, 4, 5] },
  });
}

type Talk = { id: string; workspaceId: string };
let open: (talk: Talk) => void = () => {};
/** Only the window knows how to go to a conversation. */
export const onOpenResult = (how: typeof open): void => {
  open = how;
};
export function openResult(task: ScheduledTask): void {
  const id = task.last?.threadId;
  if (!id) return;
  closeSettings();
  open({ id, workspaceId: task.workspaceId });
}

/** Says once, after a start, what was missed. The page keeps the offer. */
function offerMissed(): void {
  const all = missed();
  const [only] = all;
  if (!only) return;
  const one = all.length === 1;
  offered = showToast(
    one
      ? `“${only.title}” was due while Nagi was closed`
      : `${all.length} tasks were due while Nagi was closed`,
    {
      key: "missed-tasks",
      action: one
        ? { label: "Run now", run: () => void runNow(only) }
        : { label: "Look", run: showTasks },
      hold: () => !nagiInFront(),
    },
  );
}

/** Keeps the list in step, for as long as the window is open. */
export function followTasks(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void loadTasks().catch(() => {}), 150);
  };
  const stops = [
    on("tasks:changed", soon),
    // How a run went stands with its task.
    on("agent:event", (e) => {
      const told = ["state", "approval", "answered"].includes(e.kind);
      const ours = told && tasks()?.some((t) => t.last?.threadId === e.threadId);
      if (ours) soon();
    }),
  ];
  void loadTasks()
    .then(() => isMain() && offerMissed())
    .catch(() => {});
  return () => {
    clearTimeout(timer);
    for (const stop of stops) void stop.then((s) => s());
  };
}
