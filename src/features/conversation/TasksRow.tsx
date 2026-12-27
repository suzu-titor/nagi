import { createSignal, For, Show } from "solid-js";
import type { BuildTasks } from "../../lib/commands/build";
import { Icon } from "../../ui";

/**
 * The agent's own checklist. Shows one quiet line ("Tasks 1/3 · Add helper") and
 * opens into the full list on click.
 */
export function TasksRow(props: { tasks: BuildTasks }) {
  const [open, setOpen] = createSignal(false);
  const items = () => props.tasks.items;
  const done = () => items().filter((i) => i.state === "done").length;
  const current = () =>
    items().find((i) => i.state === "doing") ?? items().find((i) => i.state === "open");
  const allDone = () => items().length > 0 && done() === items().length;

  return (
    <div class="wk-tasks" data-open={open() ? "" : undefined}>
      <button
        type="button"
        class="wk-row"
        aria-expanded={open()}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="tasks" size={15} />
        <span class="wk-row-text">
          <span class="wk-row-verb">
            Tasks {done()}/{items().length}
          </span>
          <Show when={!allDone() ? current() : undefined}>
            {(item) => <span class="wk-row-detail"> · {item().text}</span>}
          </Show>
        </span>
        <Show when={items().length > 0}>
          <Icon name={open() ? "down" : "right"} size={12} />
        </Show>
      </button>
      <Show when={open() && items().length > 0}>
        <ul class="wk-task-list" aria-label="Agent tasks">
          <For each={items()}>
            {(item) => (
              <li class="wk-task-item" data-state={item.state}>
                <span class="wk-task-mark" aria-hidden="true">
                  <Show
                    when={item.state === "done"}
                    fallback={<span class="wk-task-dot" data-state={item.state} />}
                  >
                    <Icon name="check" size={12} />
                  </Show>
                </span>
                <span class="wk-task-text">{item.text}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}
