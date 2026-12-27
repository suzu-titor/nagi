import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import type { CalendarEvent } from "../../../lib/commands/calendar";
import { call } from "../../../lib/ipc";
import { Button, IconButton, type MenuItem, openMenu, Popover } from "../../../ui";
import {
  addDays,
  asking,
  byDay,
  calendars,
  calendarsLoaded,
  connectGoogle,
  dayKey,
  eventsVersion,
  loadCalendars,
  newEvent,
  refreshCalendars,
  showCalendar,
} from "../calendars";
import { usePage } from "../context";
import { createNow, useLocale } from "../now";
import { monthWeeks } from "../words";

const AGAIN = 5 * 60_000;
/** How far the list beside the month looks ahead. */
const AHEAD = 21;

function Events(props: { events: readonly CalendarEvent[]; day: string }) {
  const locale = useLocale();
  const time = (at: string | number) =>
    new Date(at).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
      hour12: locale().hour12,
    });
  const hours = (e: CalendarEvent) => {
    if (e.allDay) return "All day";
    // Of one that goes on for days, each day tells its own part.
    if (dayKey(new Date(e.start)) !== props.day) return `Until ${time(e.end)}`;
    return e.start === e.end ? time(e.start) : `${time(e.start)} – ${time(e.end)}`;
  };
  return (
    <ul class="nt-events">
      <For each={props.events}>
        {(event) => (
          <li>
            <strong>{event.title || "Busy"}</strong>
            <span>{hours(event)}</span>
            <Show when={event.place}>
              <span class="nt-event-place">{event.place}</span>
            </Show>
          </li>
        )}
      </For>
    </ul>
  );
}

export function Calendar() {
  const page = usePage();
  const locale = useLocale();
  const now = createNow(() => false);
  /** Months away from this one. */
  const [away, setAway] = createSignal(0);
  const shown = createMemo(() => new Date(now().getFullYear(), now().getMonth() + away(), 1));
  const weeks = createMemo(() =>
    monthWeeks(shown().getFullYear(), shown().getMonth(), locale().firstDay),
  );
  const title = () => shown().toLocaleDateString([], { month: "long", year: "numeric" });
  const isToday = (date: Date) => date.toDateString() === now().toDateString();
  const day = (date: Date, style: "narrow" | "long") =>
    date.toLocaleDateString([], { weekday: style });

  const connected = () => calendars().length > 0;
  /** The day that was pressed, and what hangs from it when there is no room beside the month. */
  const [chosen, setChosen] = createSignal<Date | null>(null);
  const [open, setOpen] = createSignal<HTMLElement | null>(null);
  const [events, setEvents] = createSignal(new Map<string, CalendarEvent[]>());
  const from = () => chosen() ?? now();
  const planned = (date: Date) => events().get(dayKey(date)) ?? [];
  const google = () => calendars().some((c) => c.google);
  let aside: HTMLElement | undefined;
  let grid!: HTMLTableSectionElement;

  onMount(() => {
    void loadCalendars().then(() => {
      // The network waits until the page has been painted.
      const first = setTimeout(() => void refreshCalendars(), 400);
      const again = setInterval(() => void refreshCalendars(), AGAIN);
      // Back from adding an event on Google's page.
      const back = () => document.visibilityState === "visible" && void refreshCalendars();
      document.addEventListener("visibilitychange", back);
      stop = () => {
        clearTimeout(first);
        clearInterval(again);
        document.removeEventListener("visibilitychange", back);
      };
      if (gone) stop();
    });
  });
  let gone = false;
  let stop = () => {};
  onCleanup(() => {
    gone = true;
    stop();
  });

  const span = createMemo(() => {
    const all = weeks().flat();
    const days = [all[0]?.date, all.at(-1)?.date, from(), addDays(from(), AHEAD)] as Date[];
    days.sort((a, b) => a.getTime() - b.getTime());
    return `${dayKey(days[0] as Date)} ${dayKey(addDays(days[3] as Date, 1))}`;
  });
  createEffect(
    on([span, eventsVersion, connected], ([days, , any]) => {
      if (!any) return setEvents(new Map());
      const [start, end] = days.split(" ") as [string, string];
      let old = false;
      onCleanup(() => {
        old = true;
      });
      void call("calendar_events", { from: start, to: end }).then(
        (found) => old || setEvents(byDay(found)),
        () => {},
      );
    }),
  );

  const connect = () => void connectGoogle(async (url) => page.shell.newTab(url));
  const menu = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const wrong = calendars().find((c) => c.problem);
    const items: MenuItem[] = [
      ...calendars().map((c) => ({
        label: c.name,
        checked: c.shown,
        onSelect: () => void showCalendar(c.id, !c.shown),
      })),
      "separator",
      {
        label: wrong ? "Try again" : "Check for changes",
        icon: "reload",
        disabled: asking(),
        onSelect: () => void refreshCalendars(true),
      },
      { label: "Connect Google Calendar", icon: "plus", onSelect: connect },
    ];
    openMenu(e.currentTarget, "Calendars", items, "end");
  };

  const press = (date: Date, at: HTMLElement) => {
    setChosen(date);
    // The list beside the month shows the day already, when there is one.
    if (!aside?.offsetParent) setOpen(at);
  };
  /** One stop for the Tab key; the arrows go from day to day. */
  const stopDay = createMemo(() => {
    const all = weeks().flat();
    const is = (d: Date | null) => d && all.find((x) => dayKey(x.date) === dayKey(d))?.date;
    return dayKey((is(chosen()) || is(now()) || shown()) as Date);
  });
  const keys = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (!step || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const days = [...grid.querySelectorAll("button")];
    const next = days[days.indexOf(document.activeElement as HTMLButtonElement) + step];
    next?.focus();
  };
  const long = (date: Date) =>
    date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  const near = (date: Date) => {
    const days = Math.round(
      (addDays(date, 0).getTime() - addDays(now(), 0).getTime()) / (24 * 3_600_000),
    );
    return days === 0 ? "Today" : days === 1 ? "Tomorrow" : long(date);
  };
  /** The chosen day, also when it is empty, and the days after it that have something. */
  const coming = createMemo(() =>
    Array.from({ length: AHEAD }, (_, n) => addDays(from(), n)).filter(
      (d, n) => n === 0 || planned(d).length > 0,
    ),
  );
  const add = (date: Date) => {
    setOpen(null);
    page.shell.newTab(newEvent(date));
  };

  return (
    <div class="nt-calendar" data-connected={connected() ? "" : undefined}>
      <div class="nt-month">
        <header class="nt-head">
          <h3 aria-live="polite">{title()}</h3>
          <Show when={away() !== 0}>
            <Button kind="quiet" onClick={() => setAway(0)}>
              Today
            </Button>
          </Show>
          <IconButton
            icon="back"
            label="Previous month"
            size={14}
            onClick={() => setAway(away() - 1)}
          />
          <IconButton
            icon="forward"
            label="Next month"
            size={14}
            onClick={() => setAway(away() + 1)}
          />
          <Show when={calendarsLoaded()}>
            <Show
              when={connected()}
              fallback={
                <IconButton
                  icon="link"
                  label="Connect Google Calendar"
                  size={14}
                  onClick={connect}
                />
              }
            >
              <IconButton
                icon="more"
                label="Calendars"
                size={14}
                aria-haspopup="menu"
                onClick={menu}
              />
            </Show>
          </Show>
        </header>
        <table aria-label={title()}>
          <thead>
            <tr>
              <For each={weeks()[0]}>
                {(d) => (
                  <th scope="col" abbr={day(d.date, "long")}>
                    {day(d.date, "narrow")}
                  </th>
                )}
              </For>
            </tr>
          </thead>
          <tbody ref={grid} onKeyDown={keys}>
            <For each={weeks()}>
              {(week) => (
                <tr>
                  <For each={week}>
                    {(d) => (
                      <td
                        data-outside={d.inMonth ? undefined : ""}
                        data-busy={planned(d.date).length ? "" : undefined}
                        data-chosen={
                          chosen() && dayKey(chosen() as Date) === dayKey(d.date) ? "" : undefined
                        }
                        aria-current={isToday(d.date) ? "date" : undefined}
                      >
                        <Show when={connected()} fallback={<span>{d.date.getDate()}</span>}>
                          <button
                            type="button"
                            tabIndex={dayKey(d.date) === stopDay() ? 0 : -1}
                            aria-label={`${long(d.date)}, ${
                              planned(d.date).length === 1
                                ? "1 event"
                                : `${planned(d.date).length} events`
                            }`}
                            onClick={(e) => press(d.date, e.currentTarget)}
                          >
                            {d.date.getDate()}
                          </button>
                        </Show>
                      </td>
                    )}
                  </For>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
      <Show when={connected()}>
        <section class="nt-coming" ref={aside} aria-label="Coming up">
          <For each={coming()}>
            {(date) => (
              <>
                <h4>{near(date)}</h4>
                <Show when={planned(date).length} fallback={<p>Nothing planned</p>}>
                  <Events events={planned(date)} day={dayKey(date)} />
                </Show>
              </>
            )}
          </For>
          <Show when={google()}>
            <Button kind="quiet" icon="plus" onClick={() => add(from())}>
              Add event
            </Button>
          </Show>
        </section>
      </Show>
      <Show when={open()} keyed>
        {(anchor) => (
          <Popover
            anchor={anchor}
            label={long(from())}
            align="start"
            size="small"
            onClose={() => {
              setOpen(null);
              anchor.focus();
            }}
          >
            <div class="nt-day">
              <h2>{near(from())}</h2>
              <Show when={planned(from()).length} fallback={<p>Nothing planned</p>}>
                <Events events={planned(from())} day={dayKey(from())} />
              </Show>
              <Show when={google()}>
                <Button icon="plus" onClick={() => add(from())}>
                  Add event
                </Button>
              </Show>
            </div>
          </Popover>
        )}
      </Show>
    </div>
  );
}
