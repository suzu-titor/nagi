const DAY = 86_400_000;

/** When a notebook last changed: "Today", "Yesterday", "Monday" or "3 May". */
export function day(time: number, now = Date.now()): string {
  const date = new Date(time);
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  if (time >= midnight) return "Today";
  if (time >= midnight - DAY) return "Yesterday";
  if (time >= midnight - 6 * DAY) return date.toLocaleDateString([], { weekday: "long" });
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString([], {
    day: "numeric",
    month: "long",
    year: sameYear ? undefined : "numeric",
  });
}

export const count = (pages: number) =>
  pages === 0 ? "No pages" : pages === 1 ? "1 page" : `${pages} pages`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** "just now", "5 minutes ago", "2 hours ago", "yesterday", "on Monday" or "on 3 May". */
export function ago(time: number, now = Date.now()): string {
  const since = Math.max(0, now - time);
  const some = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"} ago`;
  if (since < MINUTE) return "just now";
  if (since < HOUR) return some(Math.floor(since / MINUTE), "minute");
  const said = day(time, now);
  // Late at night, yesterday was a few hours ago.
  if (said === "Today" || since < 6 * HOUR) return some(Math.floor(since / HOUR), "hour");
  return said === "Yesterday" ? "yesterday" : `on ${said}`;
}
