/** The times of scheduled tasks, in words. */
import type { ScheduledTask, TaskWhen } from "../../lib/commands/tasks";

const MINUTE = 60_000;
const HOURS = 60;
const DAYS = 24 * HOURS;

export const UNITS = [
  { value: 1, one: "minute", many: "minutes" },
  { value: HOURS, one: "hour", many: "hours" },
  { value: DAYS, one: "day", many: "days" },
] as const;
/** The largest unit a gap is a whole number of. */
export const unitOf = (minutes: number) =>
  UNITS.findLast((u) => minutes >= u.value && minutes % u.value === 0) ?? UNITS[0];

/** From Monday on, as the week is worked. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;
/** The first of January 2023 was a Sunday. */
export const dayName = (day: number, weekday: "short" | "long" = "long") =>
  new Date(2023, 0, 1 + day).toLocaleDateString([], { weekday });

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const atClock = (time: string) => {
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  return clock(new Date(2023, 0, 1, hour, minute).getTime());
};

const daysBetween = (from: number, to: number) =>
  Math.round((new Date(to).setHours(0, 0, 0, 0) - new Date(from).setHours(0, 0, 0, 0)) / 864e5);

/** "today at 09:30", "on Monday at 09:30", or with the date when it is further away. */
export function dayAndTime(at: number, now = Date.now()): string {
  const away = daysBetween(now, at);
  const near = { [-1]: "yesterday", 0: "today", 1: "tomorrow" }[away];
  if (near) return `${near} at ${clock(at)}`;
  const date = new Date(at);
  const said =
    Math.abs(away) < 7
      ? date.toLocaleDateString([], { weekday: "long" })
      : date.toLocaleDateString([], {
          day: "numeric",
          month: "long",
          year: date.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric",
        });
  return `on ${said} at ${clock(at)}`;
}

/** The time today, otherwise the day. */
export function shortly(at: number, now = Date.now()): string {
  const away = daysBetween(now, at);
  if (away === 0) return clock(at);
  if (away === 1) return "Tomorrow";
  const how =
    away < 7 ? ({ weekday: "short" } as const) : ({ day: "numeric", month: "short" } as const);
  return new Date(at).toLocaleDateString([], how);
}

/** How often, in one line. */
export function said(when: TaskWhen, now = Date.now()): string {
  if (when.kind === "once") return `Once, ${dayAndTime(when.at, now)}`;
  if (when.kind === "every") {
    const unit = unitOf(when.minutes);
    const n = when.minutes / unit.value;
    return n === 1 ? `Every ${unit.one}` : `Every ${n} ${unit.many}`;
  }
  const days = WEEK.filter((d) => when.days.includes(d));
  const time = atClock(when.time);
  if (days.length === 7) return `Daily at ${time}`;
  if (days.join() === "1,2,3,4,5") return `Weekdays at ${time}`;
  if (days.join() === "6,0") return `Weekends at ${time}`;
  const names = days.map((d) => dayName(d, days.length > 2 ? "short" : "long"));
  return `${new Intl.ListFormat("en", { type: "conjunction" }).format(names)} at ${time}`;
}

/** When it comes round next. */
export function nextSaid(task: ScheduledTask, who: string, now = Date.now()): string {
  if (task.paused) return "Paused";
  if (task.waitsUntil) {
    return `${who} has used up its limit. Starts ${dayAndTime(task.waitsUntil, now)}`;
  }
  return task.nextAt ? `Next start ${dayAndTime(task.nextAt, now)}` : "Its time has passed";
}

/** The next time, as the core will work it out, for the dialog. Null when there is none. */
export function nextOf(when: TaskWhen, now = Date.now()): number | null {
  if (when.kind === "once") return when.at > now ? when.at : null;
  if (when.kind === "every") return now + when.minutes * MINUTE;
  const [hour = 0, minute = 0] = when.time.split(":").map(Number);
  for (let ahead = 0; ahead <= 7; ahead += 1) {
    const day = new Date(now);
    day.setDate(day.getDate() + ahead);
    day.setHours(hour, minute, 0, 0);
    if (when.days.includes(day.getDay()) && day.getTime() > now) return day.getTime();
  }
  return null;
}
