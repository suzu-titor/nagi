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
