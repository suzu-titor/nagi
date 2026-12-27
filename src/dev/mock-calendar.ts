/** Made-up calendars for the new tab page: `?calendar` has two connected. Development only. */
import type { CalendarEvent, CalendarInfo } from "../lib/commands/calendar";
import type { Handlers } from "./mock-tools";

const key = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function calendarHandlers(): Handlers {
  const info = (id: string, name: string): CalendarInfo => ({
    id,
    name,
    google: true,
    shown: true,
    fetchedAt: Date.now(),
    problem: null,
  });
  let list = new URLSearchParams(location.search).has("calendar")
    ? [info("work", "Harbour office"), info("home", "Family")]
    : [];
  const today = new Date();
  const at = (days: number, hour = 0, minute = 0) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + days, hour, minute);
  const timed = (
    calendar: string,
    title: string,
    days: number,
    [hour, minute]: [number, number],
    minutes: number,
    place = "",
  ): CalendarEvent => ({
    calendar,
    title,
    place,
    allDay: false,
    start: at(days, hour, minute).getTime(),
    end: at(days, hour, minute).getTime() + minutes * 60_000,
  });
  const whole = (calendar: string, title: string, days: number, length = 1): CalendarEvent => ({
    calendar,
    title,
    place: "",
    allDay: true,
    start: key(at(days)),
    end: key(at(days + length)),
  });
  const events = [
    whole("home", "Mina visits", -1, 3),
    timed("work", "Tide table review", 0, [9, 30], 45, "Room 2, Harbour office"),
    timed("home", "Dinner at Oskar’s", 0, [19, 0], 120, "Quay Street 14"),
    timed("work", "Night watch", 1, [22, 0], 480),
    timed("work", "Survey boat goes out", 4, [6, 15], 300, "Pier 3"),
    whole("home", "Library books due", 6),
    timed("work", "Stand-up", 8, [9, 0], 15),
    timed("work", "Stand-up", -6, [9, 0], 15),
    timed("home", "Dentist", -12, [14, 20], 40),
  ];
  return {
    calendar_list: () => list,
    calendar_events: () => events.filter((e) => list.some((c) => c.id === e.calendar && c.shown)),
    calendar_refresh: () => {
      list = list.map((c) => ({ ...c, fetchedAt: Date.now() }));
      return list;
    },
    calendar_add: () => {
      const added = info("tides", "Tide tables");
      list = [...list, added];
      return added;
    },
    calendar_look: () => [],
    calendar_show: ({ id, shown }) => {
      list = list.map((c) => (c.id === id ? { ...c, shown } : c));
      return null;
    },
    calendar_remove: ({ id }) => {
      list = list.filter((c) => c.id !== id);
      return null;
    },
  };
}
