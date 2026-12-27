/** The person's calendars: connecting them, asking again, and what happens on which day. */
import { createSignal } from "solid-js";
import { runtime, session, tabs } from "../../lib/app-state";
import type { CalendarEvent, CalendarInfo } from "../../lib/commands/calendar";
import { AppError, call } from "../../lib/ipc";
import { showToast } from "../../ui";

const SETTINGS = "https://calendar.google.com/calendar/u/0/r/settings";
const LOOK_EVERY = 1200;
const LOOK_FOR = 10 * 60_000;
/** Long enough that going back and forth between tabs does not ask each time. */
const FRESH = 60_000;

const [list, setList] = createSignal<CalendarInfo[]>([]);
const [loaded, setLoaded] = createSignal(false);
/** Goes up when there may be other events than before. */
const [version, setVersion] = createSignal(0);
const [asking, setAsking] = createSignal(false);

export { asking, list as calendars, loaded as calendarsLoaded, version as eventsVersion };

const words = (cause: unknown, otherwise: string) =>
  cause instanceof AppError ? cause.message : otherwise;
const take = (next: CalendarInfo[]) => {
  setList(next);
  setLoaded(true);
  setVersion((v) => v + 1);
};

export async function loadCalendars(): Promise<void> {
  if (loaded()) return;
  await call("calendar_list").then(take, () => {});
}

/** Asks again, unless that was just done. */
export async function refreshCalendars(now = false): Promise<void> {
  const oldest = Math.min(...list().map((c) => c.fetchedAt));
  if (asking() || !list().length || (!now && Date.now() - oldest < FRESH)) return;
  setAsking(true);
  try {
    take(await call("calendar_refresh"));
    const wrong = now && list().find((c) => c.problem);
    if (wrong) showToast(`${wrong.name}: ${wrong.problem}`, { error: true });
  } catch (cause) {
    if (now) showToast(words(cause, "Couldn't ask the calendars."), { error: true });
  }
  setAsking(false);
}

export async function showCalendar(id: string, shown: boolean): Promise<void> {
  await call("calendar_show", { id, shown }).then(
    () => take(list().map((c) => (c.id === id ? { ...c, shown } : c))),
    (cause) => showToast(words(cause, "Couldn't save that."), { error: true }),
  );
}

export async function removeCalendar(id: string): Promise<void> {
  const name = list().find((c) => c.id === id)?.name;
  await call("calendar_remove", { id }).then(
    () => {
      take(list().filter((c) => c.id !== id));
      showToast(`Removed ${name} from Nagi. It is unchanged where it came from.`);
    },
    (cause) => showToast(words(cause, "Couldn't remove it."), { error: true }),
  );
}

/** By its address, for a calendar that is not Google's. Answers with what went wrong, if anything. */
export async function addCalendar(address: string): Promise<string | null> {
  try {
    const added = await call("calendar_add", { address });
    take([...list().filter((c) => c.id !== added.id), added]);
    return null;
  } catch (cause) {
    return words(cause, "Couldn't connect that calendar.");
  }
}

let looking: symbol | null = null;

/**
 * Opens the settings of Google Calendar and waits there until a calendar is chosen. Nagi takes its
 * private address from the page, or from Google's copy button, so nobody has to carry it over.
 */
export async function connectGoogle(newTab: (url: string) => Promise<unknown>): Promise<void> {
  await newTab(SETTINGS);
  const tab = session.activeTabId;
  if (!tab || !tabs.some((t) => t.id === tab)) return;
  const mine = Symbol("looking");
  looking = mine;
  const say = (message: string) =>
    showToast(message, {
      key: "calendar",
      hold: () => looking === mine,
      action: { label: "Stop", run: () => (looking = null) },
    });
  const steps = {
    choose: "Choose your calendar on the left. Nagi does the rest.",
    copy: "Press the copy button at “Secret address in iCal format”.",
  };
  let step: keyof typeof steps | null = null;
  let chosen = 0;
  const until = Date.now() + LOOK_FOR;
  while (looking === mine && Date.now() < until && tabs.some((t) => t.id === tab)) {
    try {
      const found = await call("calendar_look", { tabId: tab });
      if (found.length) {
        take([...list().filter((c) => !found.some((f) => f.id === c.id)), ...found]);
        looking = null;
        const names = found.map((c) => c.name).join(", ");
        showToast(`Connected ${names}`, {
          key: "calendar",
          action: { label: "Connect another", run: () => void connectGoogle(newTab) },
        });
        return;
      }
    } catch (cause) {
      looking = null;
      showToast(words(cause, "Couldn't connect the calendar."), { key: "calendar", error: true });
      return;
    }
    const url = runtime[tab]?.url ?? "";
    // Google's page of one calendar. The address is on it at once, or hidden until it is copied.
    chosen = /\/settings\/calendar\//.test(url) ? chosen + 1 : 0;
    const next = chosen > 4 ? "copy" : url.includes("/settings") ? "choose" : null;
    if (next && next !== step) say(steps[next]);
    step = next ?? step;
    await new Promise((done) => setTimeout(done, LOOK_EVERY));
  }
  if (looking === mine) looking = null;
}

const two = (n: number) => String(n).padStart(2, "0");
/** "2026-12-27", on this computer's clock. */
export const dayKey = (d: Date) =>
  `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
export const addDays = (d: Date, days: number) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

/** The events of each day, whole days first. One that lasts longer stands in each of its days. */
export function byDay(events: readonly CalendarEvent[]): Map<string, CalendarEvent[]> {
  const days = new Map<string, CalendarEvent[]>();
  const put = (day: string, event: CalendarEvent) =>
    days.set(day, [...(days.get(day) ?? []), event]);
  for (const event of events) {
    const first = new Date(typeof event.start === "string" ? `${event.start}T00:00` : event.start);
    const after = new Date(typeof event.end === "string" ? `${event.end}T00:00` : event.end);
    // Something without a length still has its day, and an end at midnight is not the next day.
    const last = after > first ? new Date(after.getTime() - 1) : first;
    for (let day = addDays(first, 0), n = 0; day <= last && n < 400; day = addDays(day, 1), n += 1)
      put(dayKey(day), event);
  }
  for (const all of days.values()) all.sort((a, b) => Number(b.allDay) - Number(a.allDay));
  return days;
}

/** Google's page for a new event on this day. */
export const newEvent = (day: Date) => {
  const compact = (d: Date) => dayKey(d).replaceAll("-", "");
  const dates = `${compact(day)}/${compact(addDays(day, 1))}`;
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&dates=${dates}`;
};

/** For tests, which start with an empty machine each time. */
export const forgetCalendars = () => {
  looking = null;
  setList([]);
  setLoaded(false);
};
