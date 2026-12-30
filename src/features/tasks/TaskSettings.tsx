import { createSignal, createUniqueId, For, onMount, Show } from "solid-js";
import { workspaces } from "../../lib/app-state";
import type { ScheduledTask, TaskWhen } from "../../lib/commands/tasks";
import { call } from "../../lib/ipc";
import { Button, Dialog, IconButton, openMenu } from "../../ui";
import { loadProviders, providers } from "../conversation/state";
import { STATE } from "../conversation/words";
import { Row } from "../settings/parts";
import { act, loadTasks, openResult, runNow, setEditing, tasks, write } from "./state";
import "./tasks.css";
import { dayAndTime, nextSaid, said } from "./when";

const EXAMPLES: { title: string; text: string; when: TaskWhen }[] = [
  {
    title: "Look for outdated packages",
    text: "Look for outdated packages and known problems in them. Update what is safe, run the tests, and tell me what is left.",
    when: { kind: "days", time: "09:00", days: [1] },
  },
  {
    title: "Sum up yesterday's work",
    text: "Read the commits since yesterday and sum up in a few lines what changed and what is still open. Change nothing.",
    when: { kind: "days", time: "08:30", days: [1, 2, 3, 4, 5] },
  },
  {
    title: "Run the tests",
    text: "Run all tests. If one fails, find out why and mend it.",
    when: { kind: "every", minutes: 6 * 60 },
  },
];

const busy = (task: ScheduledTask) =>
  ["queued", "running", "waiting"].includes(task.last?.state ?? "");

/** How it went the last time, in one line that leads to its conversation. */
function Last(props: { task: ScheduledTask }) {
  const last = () => props.task.last;
  const words = () => {
    const l = last();
    if (!l) return null;
    if (l.state === "gone") return `Ran ${dayAndTime(l.at)}`;
    const how = STATE[l.state];
    return busy(props.task) ? how : `${how} ${dayAndTime(l.at)}`;
  };
  return (
    <Show when={last()}>
      {(l) => (
        <p class="sched-last" data-state={l().state}>
          <Show when={l().threadId && l().state !== "gone"} fallback={<span>{words()}</span>}>
            <button type="button" class="sched-link" onClick={() => openResult(props.task)}>
              {words()}
            </button>
          </Show>
          <Show when={l().state === "failed" && l().message}>
            {(why) => <span class="sched-why">{why()}</span>}
          </Show>
        </p>
      )}
    </Show>
  );
}

function TaskRow(props: { task: ScheduledTask; onDelete: () => void }) {
  const task = () => props.task;
  const id = createUniqueId();
  const project = () => workspaces().find((w) => w.id === task().workspaceId)?.name ?? "";
  const who = () => providers()?.find((p) => p.id === task().provider)?.name ?? task().provider;
  const more = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(e.currentTarget, `More for ${task().title}`, [
      {
        label: "Run now",
        icon: "play",
        disabled: busy(task()),
        onSelect: () => void runNow(task()),
      },
      { label: "Edit…", icon: "edit", onSelect: () => setEditing(task()) },
      "separator",
      { label: "Delete…", icon: "trash", danger: true, onSelect: props.onDelete },
    ]);
  return (
    <li class="sched-task" data-setting={`${task().title} ${task().text}`} aria-labelledby={id}>
      <div class="sched-main st-name">
        <h3 id={id}>{task().title}</h3>
        <p class="sched-brief">{task().text}</p>
        <p>
          {said(task().when)} in {project()}. {nextSaid(task(), who())}.
        </p>
        <Last task={task()} />
      </div>
      <div class="sched-side">
        <input
          class="ui-switch"
          type="checkbox"
          role="switch"
          aria-label={`${task().title} is on`}
          title={task().paused ? "Go on" : "Pause"}
          checked={!task().paused}
          aria-checked={!task().paused}
          onChange={(e) => {
            const paused = !e.currentTarget.checked;
            void act(() => call("task_pause", { id: task().id, paused }));
          }}
        />
        <IconButton icon="more" label={`More for ${task().title}`} onClick={more} />
      </div>
      <Show when={task().missedAt}>
        {(at) => (
          <div class="sched-missed">
            <p>It was due {dayAndTime(at())}, while Nagi was closed or asleep.</p>
            <Button
              kind="quiet"
              onClick={() => void act(() => call("task_skip", { id: task().id }))}
            >
              Skip
            </Button>
            <Button onClick={() => void runNow(task())}>Run now</Button>
          </div>
        )}
      </Show>
    </li>
  );
}

/** Builds that start by themselves at a time the person chose. */
export function TaskSettings() {
  const [deleting, setDeleting] = createSignal<ScheduledTask | null>(null);
  onMount(() => {
    void loadTasks().catch(() => {});
    if (!providers()) void loadProviders().catch(() => {});
  });
  return (
    <div class="sched">
      <Row
        label="Builds that start by themselves"
        note="Nagi sends your request at its time, while it is open. A time it was closed for is offered to you once."
        also="schedule scheduled task cron timer repeat automatic nightly daily weekly"
      >
        <Button icon="plus" onClick={() => write()}>
          New task
        </Button>
      </Row>
      <Show
        when={tasks()?.length}
        fallback={
          <Show when={tasks()}>
            <section class="sched-examples" aria-label="Examples">
              <p>For a start, take one of these and change it:</p>
              <ul>
                <For each={EXAMPLES}>
                  {(one) => (
                    <li>
                      <button type="button" onClick={() => write(one)}>
                        <span>{one.title}</span>
                        <small>{said(one.when)}</small>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </section>
          </Show>
        }
      >
        <ul class="sched-list">
          <For each={tasks()}>
            {(task) => <TaskRow task={task} onDelete={() => setDeleting(task)} />}
          </For>
        </ul>
      </Show>
      <Dialog
        open={deleting() !== null}
        title={`Delete “${deleting()?.title}”?`}
        onClose={() => setDeleting(null)}
        footer={
          <>
            <Button kind="quiet" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              kind="danger"
              onClick={() => {
                const id = deleting()?.id;
                setDeleting(null);
                if (id) void act(() => call("task_delete", { id }));
              }}
            >
              Delete task
            </Button>
          </>
        }
      >
        <p>It won't start again. The conversations it made stay.</p>
      </Dialog>
    </div>
  );
}
