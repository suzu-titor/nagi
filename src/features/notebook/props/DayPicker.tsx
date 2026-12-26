import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import { Button, IconButton } from "../../../ui";
import { useLocale } from "../../newtab/now";
import { monthWeeks } from "../../newtab/words";
import { dayFrom, dayKey, longDay } from "../linked";
import { isDay } from "./values";

/** A month to choose a day from. The system's own calendar is blue and ignores the theme. */
export function DayPicker(props: {
  label: string;
  value: string | undefined;
  onPick: (day: string | null) => void;
}) {
  const locale = useLocale();
  const today = dayKey();
  const [at, setAt] = createSignal((props.value && dayFrom(props.value)) || new Date());
  const [wrong, setWrong] = createSignal(false);
  let grid!: HTMLTableElement;
  const month = createMemo(() => at().getFullYear() * 12 + at().getMonth());
  const weeks = createMemo(() =>
    monthWeeks(Math.floor(month() / 12), month() % 12, locale().firstDay),
  );
  const title = () => at().toLocaleDateString([], { month: "long", year: "numeric" });
  const focus = () => grid.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  onMount(focus);

  /** The same day in another month, or its last one when it is shorter. */
  const inMonths = (by: number) => {
    const [y, m] = [at().getFullYear(), at().getMonth() + by];
    const day = Math.min(at().getDate(), new Date(y, m + 1, 0).getDate());
    setAt(new Date(y, m, day));
  };
  const inDays = (by: number) =>
    setAt(new Date(at().getFullYear(), at().getMonth(), at().getDate() + by));
  const key = (event: KeyboardEvent) => {
    const inWeek = (at().getDay() - locale().firstDay + 7) % 7;
    const days = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -inWeek,
      End: 6 - inWeek,
    }[event.key];
    const months = { PageUp: -1, PageDown: 1 }[event.key];
    if (days !== undefined) inDays(days);
    else if (months) inMonths(event.shiftKey ? months * 12 : months);
    else return;
    event.preventDefault();
    event.stopPropagation();
    focus();
  };

  return (
    <div class="pp-days">
      <input
        aria-label={`${props.label} as year, month and day`}
        aria-invalid={wrong()}
        placeholder={today}
        value={props.value ?? ""}
        onInput={(e) => {
          const typed = e.currentTarget.value.trim();
          setWrong(false);
          const day = isDay(typed) && dayFrom(typed);
          if (day) setAt(day);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.isComposing) return;
          e.preventDefault();
          const typed = e.currentTarget.value.trim();
          if (!typed || isDay(typed)) props.onPick(typed || null);
          else setWrong(true);
        }}
      />
      <Show when={wrong()}>
        <p class="pp-wrong" role="alert">
          Write the day like {today}.
        </p>
      </Show>
      <header>
        <h2 aria-live="polite">{title()}</h2>
        <IconButton icon="back" label="Previous month" size={14} onClick={() => inMonths(-1)} />
        <IconButton icon="forward" label="Next month" size={14} onClick={() => inMonths(1)} />
      </header>
      <table ref={grid} aria-label={title()}>
        <thead>
          <tr>
            <For each={weeks()[0]}>
              {({ date }) => (
                <th scope="col" abbr={date.toLocaleDateString([], { weekday: "long" })}>
                  {date.toLocaleDateString([], { weekday: "narrow" })}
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
                  {({ date, inMonth }) => (
                    <td>
                      <button
                        type="button"
                        aria-label={longDay(date)}
                        aria-pressed={dayKey(date) === props.value}
                        aria-current={dayKey(date) === today ? "date" : undefined}
                        data-outside={inMonth ? undefined : ""}
                        tabIndex={dayKey(date) === dayKey(at()) ? 0 : -1}
                        onKeyDown={key}
                        onClick={() => props.onPick(dayKey(date))}
                      >
                        {date.getDate()}
                      </button>
                    </td>
                  )}
                </For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
      <footer>
        <Show when={props.value}>
          <Button kind="quiet" data-size="small" onClick={() => props.onPick(null)}>
            Clear
          </Button>
        </Show>
        <Button kind="quiet" data-size="small" onClick={() => props.onPick(today)}>
          Today
        </Button>
      </footer>
    </div>
  );
}
