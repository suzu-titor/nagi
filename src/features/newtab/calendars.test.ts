// @vitest-environment jsdom
/** The person's calendars: connecting one, and what lands on which day. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent, CalendarInfo } from "../../lib/commands/calendar";

const { call, showToast } = vi.hoisted(() => ({ call: vi.fn(), showToast: vi.fn() }));
vi.mock("../../lib/ipc", () => ({
  call,
  on: async () => () => {},
  AppError: class extends Error {},
}));
vi.mock("../../ui", () => ({ showToast }));

import { setRuntime, setSession, setTabs } from "../../lib/app-state";
import { byDay, calendars, connectGoogle, dayKey, forgetCalendars, newEvent } from "./calendars";

const event = (title: string, start: string | number, end: string | number): CalendarEvent => ({
  ...{ calendar: "c", title, place: "", allDay: typeof start === "string", start, end },
});
const moment = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
const said = () => showToast.mock.calls.map(([words]) => words as string);

describe("byDay", () => {
  it("puts a whole day first, and one that goes on into each of its days", () => {
    const days = byDay([
      event("Dinner", moment(27, 19), moment(27, 21)),
      event("Visit", "2026-12-26", "2026-12-29"),
      event("Night watch", moment(27, 22), moment(28, 6)),
    ]);
    const titles = (day: string) => days.get(day)?.map((e) => e.title);
    expect(titles("2026-12-26")).toEqual(["Visit"]);
    expect(titles("2026-12-27")).toEqual(["Visit", "Dinner", "Night watch"]);
    expect(titles("2026-12-28")).toEqual(["Visit", "Night watch"]);
    expect(titles("2026-12-29")).toBeUndefined();
  });

  it("ends one at midnight on its own day, and keeps one without a length", () => {
    const days = byDay([
      event("Late", moment(27, 20), moment(28, 0)),
      event("Call", moment(27, 9), moment(27, 9)),
    ]);
    expect([...days.keys()]).toEqual(["2026-12-27"]);
  });

  it("asks Google for a new event on that day", () => {
    expect(newEvent(new Date(2026, 11, 31))).toContain("dates=20261231/20270101");
    expect(dayKey(new Date(2026, 0, 5))).toBe("2026-01-05");
  });
});

describe("connectGoogle", () => {
  const found: CalendarInfo = {
    ...{ id: "a", name: "Family", google: true, shown: true, fetchedAt: 1, problem: null },
  };
  const open = async () => {
    setTabs([{ id: "t1", url: "https://calendar.google.com/" } as never]);
    setSession("activeTabId", "t1");
  };
  const at = (url: string) => setRuntime({ t1: { url } as never });

  beforeEach(() => {
    vi.useFakeTimers();
    call.mockReset();
    showToast.mockReset();
    forgetCalendars();
  });
  afterEach(() => vi.useRealTimers());

  it("leads there and takes the calendar by itself once it is chosen", async () => {
    let answer: CalendarInfo[] = [];
    call.mockImplementation(async () => answer);
    at("https://calendar.google.com/calendar/u/0/r/settings");
    const done = connectGoogle(open);
    await vi.advanceTimersByTimeAsync(1300);
    expect(said()).toEqual(["Choose your calendar on the left. Nagi does the rest."]);
    answer = [found];
    await vi.advanceTimersByTimeAsync(1300);
    await done;
    expect(calendars()).toEqual([found]);
    expect(said().at(-1)).toBe("Connected Family");
  });

  it("asks for Google's copy button only when the address stays hidden", async () => {
    call.mockResolvedValue([]);
    at("https://calendar.google.com/calendar/u/0/r/settings/calendar/abc");
    const done = connectGoogle(open);
    await vi.advanceTimersByTimeAsync(3000);
    expect(said().some((s) => s.includes("copy button"))).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(said().at(-1)).toContain("Press the copy button");
    setTabs([]);
    await vi.advanceTimersByTimeAsync(1300);
    await done;
    const asked = call.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(call.mock.calls.length).toBe(asked);
  });
});
