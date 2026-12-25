import { createMemo, createSignal, For } from "solid-js";
import { IconButton } from "../../../ui";
import { createNow, useLocale } from "../now";
import { monthWeeks } from "../words";

export function Calendar() {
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

  return (
    <div class="nt-calendar">
      <header class="nt-head">
        <h3 aria-live="polite">{title()}</h3>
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
        <tbody>
          <For each={weeks()}>
            {(week) => (
              <tr>
                <For each={week}>
                  {(d) => (
                    <td
                      data-outside={d.inMonth ? undefined : ""}
                      aria-current={isToday(d.date) ? "date" : undefined}
                    >
                      <span>{d.date.getDate()}</span>
                    </td>
                  )}
                </For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  );
}
