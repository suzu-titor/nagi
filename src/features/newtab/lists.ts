/** The shapes of the quick note and the task lists, and every change to them. */
import { field } from "../../lib/prefs/fill";

export interface Note {
  text: string;
}
export const NO_NOTE: Note = { text: "" };
export function repairNote(saved: unknown): Note {
  const text = field(saved, "text");
  return { text: typeof text === "string" ? text : "" };
}

export interface Task {
  id: string;
  text: string;
  done: boolean;
}
export interface TaskList {
  id: string;
  name: string;
  tasks: Task[];
}
export interface Tasks {
  active: string;
  lists: TaskList[];
}

export const NO_TASKS: Tasks = {
  active: "first",
  lists: [{ id: "first", name: "Today", tasks: [] }],
};

const text = (value: unknown): value is string => typeof value === "string";

export function repairTasks(saved: unknown): Tasks {
  const lists = field(saved, "lists");
  const good = (Array.isArray(lists) ? lists : [])
    .filter((l) => text(l?.id) && text(l?.name))
    .map((l) => ({
      id: l.id as string,
      name: l.name as string,
      tasks: (Array.isArray(l.tasks) ? l.tasks : [])
        .filter((t: Task) => text(t?.id) && text(t?.text))
        .map((t: Task) => ({ id: t.id, text: t.text, done: t.done === true })),
    }));
  if (!good.length) return NO_TASKS;
  const active = field(saved, "active");
  return {
    lists: good,
    active: good.some((l) => l.id === active) ? (active as string) : (good[0] as TaskList).id,
  };
}

export const activeList = (tasks: Tasks): TaskList =>
  tasks.lists.find((l) => l.id === tasks.active) ?? (tasks.lists[0] as TaskList);

const inActive = (tasks: Tasks, change: (tasks: Task[]) => Task[]): Tasks => {
  const open = activeList(tasks).id;
  return {
    ...tasks,
    lists: tasks.lists.map((l) => (l.id === open ? { ...l, tasks: change(l.tasks) } : l)),
  };
};

export function addTask(tasks: Tasks, words: string): Tasks {
  const clean = words.trim().slice(0, 300);
  if (!clean) return tasks;
  return inActive(tasks, (all) => [...all, { id: crypto.randomUUID(), text: clean, done: false }]);
}
export const tickTask = (tasks: Tasks, id: string, done: boolean): Tasks =>
  inActive(tasks, (all) => all.map((t) => (t.id === id ? { ...t, done } : t)));
export const removeTask = (tasks: Tasks, id: string): Tasks =>
  inActive(tasks, (all) => all.filter((t) => t.id !== id));
export const clearDone = (tasks: Tasks): Tasks =>
  inActive(tasks, (all) => all.filter((t) => !t.done));

export function addList(tasks: Tasks, name: string): Tasks {
  const list = { id: crypto.randomUUID(), name: name.trim().slice(0, 40) || "New list", tasks: [] };
  return { active: list.id, lists: [...tasks.lists, list] };
}
export function renameList(tasks: Tasks, name: string): Tasks {
  const clean = name.trim().slice(0, 40);
  const open = activeList(tasks).id;
  if (!clean) return tasks;
  return { ...tasks, lists: tasks.lists.map((l) => (l.id === open ? { ...l, name: clean } : l)) };
}
/** The last list is emptied rather than removed. */
export function removeList(tasks: Tasks): Tasks {
  const open = activeList(tasks).id;
  const rest = tasks.lists.filter((l) => l.id !== open);
  return rest.length ? { active: (rest[0] as TaskList).id, lists: rest } : NO_TASKS;
}
