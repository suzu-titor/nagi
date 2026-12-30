import { onCleanup, onMount, Show } from "solid-js";
import type { ScheduledTask } from "../../lib/commands/tasks";
import { Icon } from "../../ui";
import type { Opener } from "../settings/startup";
import { continueIn } from "../shell/between";
import { goToLayout } from "../shell/navigate";
import { listThreads, openThread } from "../t3";
import { followTasks, missed, onOpenResult, showTasks, tasks } from "./state";
import { TaskDialog } from "./TaskDialog";
import { shortly } from "./when";

const timeOf = (task: ScheduledTask) => task.waitsUntil ?? task.nextAt ?? 0;

/** What scheduled tasks put over the window, and what they keep running. */
export function TaskLayers(props: { actions: Opener }) {
  onOpenResult((talk) => {
    // What a task did stands in Build, wherever that keeps its conversations.
    if (listThreads().some((thread) => thread.id === talk.id)) {
      if (goToLayout("build")) void openThread(talk.id).catch(() => {});
    } else void continueIn(talk, "build", props.actions as never);
  });
  onMount(() => onCleanup(followTasks()));
  return <TaskDialog />;
}

/** Above the foot of the conversations, while there is a task: what comes next, or was missed. */
export function TasksLine() {
  const next = () =>
    (tasks() ?? [])
      .filter((t) => !t.paused && (t.waitsUntil ?? t.nextAt))
      .sort((a, b) => timeOf(a) - timeOf(b))[0];
  const line = () => {
    const [only, ...more] = missed();
    if (only) return { name: more.length ? `${more.length + 1} missed tasks` : only.title };
    const task = next();
    return task && { name: task.title, at: timeOf(task) };
  };
  return (
    <Show when={line()}>
      {(l) => (
        <button
          type="button"
          class="sched-next"
          title="Scheduled tasks"
          data-missed={missed().length ? "" : undefined}
          onClick={showTasks}
        >
          <Icon name="clock" size={14} />
          <span>{l().name}</span>
          <small>{l().at ? shortly(l().at as number) : "Missed"}</small>
        </button>
      )}
    </Show>
  );
}
