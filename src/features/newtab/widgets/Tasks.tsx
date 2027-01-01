import { createSignal, For, onMount, Show } from "solid-js";
import { Icon, IconButton, type MenuItem, openMenu, rowsMove, showToast } from "../../../ui";
import { kept } from "../kept";
import {
  activeList,
  addList,
  addTask,
  clearDone,
  NO_TASKS,
  removeList,
  removeTask,
  renameList,
  repairTasks,
  type Tasks as TaskData,
  tickTask,
} from "../lists";

export const tasks = kept<TaskData>("tasks", NO_TASKS, repairTasks);

export function Tasks() {
  onMount(() => void tasks.load());
  const list = () => activeList(tasks.value());
  /** Naming a new list, or giving this one another name. */
  const [naming, setNaming] = createSignal<"new" | "rename" | null>(null);

  const undoable = (next: TaskData, said: string) => {
    const before = tasks.value();
    tasks.set(next, 0);
    showToast(said, { action: { label: "Undo", run: () => tasks.set(before, 0) } });
  };

  const menu = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const items: MenuItem[] = [
      ...tasks.value().lists.map((l) => ({
        label: l.name,
        checked: l.id === list().id,
        onSelect: () => tasks.set({ ...tasks.value(), active: l.id }),
      })),
      "separator",
      { label: "New list", icon: "plus", onSelect: () => setNaming("new") },
      { label: "Rename list", icon: "edit", onSelect: () => setNaming("rename") },
      {
        label: "Clear finished tasks",
        icon: "check",
        disabled: !list().tasks.some((t) => t.done),
        onSelect: () => undoable(clearDone(tasks.value()), "Cleared finished tasks"),
      },
      {
        label: "Delete list",
        icon: "trash",
        onSelect: () => undoable(removeList(tasks.value()), `Deleted ${list().name}`),
      },
    ];
    openMenu(e.currentTarget, "Task lists", items, "end");
  };

  const name = (value: string) => {
    const what = naming();
    setNaming(null);
    if (!value.trim()) return;
    tasks.set(what === "new" ? addList(tasks.value(), value) : renameList(tasks.value(), value), 0);
  };

  return (
    <div class="nt-tasks">
      <header class="nt-head">
        <Show
          when={naming()}
          fallback={
            <>
              <h3>{list().name}</h3>
              <IconButton
                icon="more"
                label="Task lists"
                size={14}
                aria-haspopup="menu"
                disabled={!tasks.loaded()}
                onClick={menu}
              />
            </>
          }
        >
          <input
            class="nt-input"
            aria-label="Name of the list"
            maxLength={40}
            ref={(el) => queueMicrotask(() => el.select())}
            value={naming() === "rename" ? list().name : ""}
            onKeyDown={(e) => {
              if (e.key === "Enter") name(e.currentTarget.value);
              else if (e.key === "Escape") {
                e.stopPropagation();
                setNaming(null);
              }
            }}
            onBlur={(e) => name(e.currentTarget.value)}
          />
        </Show>
      </header>
      <ul ref={rowsMove}>
        <For each={list().tasks}>
          {(task) => (
            <li data-done={task.done ? "" : undefined}>
              <label>
                <input
                  type="checkbox"
                  checked={task.done}
                  onChange={(e) =>
                    tasks.set(tickTask(tasks.value(), task.id, e.currentTarget.checked))
                  }
                />
                <span>{task.text}</span>
              </label>
              <IconButton
                icon="close"
                label={`Remove ${task.text}`}
                size={12}
                onClick={() => undoable(removeTask(tasks.value(), task.id), "Removed a task")}
              />
            </li>
          )}
        </For>
      </ul>
      <form
        class="nt-add-task"
        onSubmit={(e) => {
          e.preventDefault();
          const input = e.currentTarget.elements[0] as HTMLInputElement;
          tasks.set(addTask(tasks.value(), input.value), 0);
          input.value = "";
        }}
      >
        <Icon name="plus" size={14} />
        <input
          type="text"
          aria-label="Add a task"
          placeholder="Add a task"
          disabled={!tasks.loaded()}
        />
      </form>
    </div>
  );
}
