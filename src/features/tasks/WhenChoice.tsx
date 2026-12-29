import { For, Match, Switch } from "solid-js";
import type { TaskWhen } from "../../lib/commands/tasks";
import { Segmented } from "../../ui";
import { dayName, UNITS, unitOf, WEEK } from "./when";

const two = (n: number) => String(n).padStart(2, "0");
const dateOf = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const timeOf = (at: number) => {
  const d = new Date(at);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};

/** Once, on days of the week, or every so often. Each keeps to what the others said. */
export function WhenChoice(props: { value: TaskWhen; set: (when: TaskWhen) => void }) {
  const time = () => {
    const now = props.value;
    return now.kind === "days" ? now.time : now.kind === "once" ? timeOf(now.at) : "09:00";
  };
  const turnTo = (kind: TaskWhen["kind"]) => {
    if (kind === props.value.kind) return;
    if (kind === "every") return props.set({ kind, minutes: 6 * 60 });
    if (kind === "days") return props.set({ kind, time: time(), days: [1, 2, 3, 4, 5] });
    const [hour = 9, minute = 0] = time().split(":").map(Number);
    const at = new Date();
    at.setHours(hour, minute, 0, 0);
    if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1);
    props.set({ kind, at: at.getTime() });
  };
  const moment = (date: string, clock: string) => {
    const at = new Date(`${date}T${clock}`).getTime();
    if (Number.isFinite(at)) props.set({ kind: "once", at });
  };

  return (
    <div class="sched-when">
      <Segmented
        label="How often"
        value={props.value.kind}
        options={[
          { value: "once", label: "Once" },
          { value: "days", label: "On days" },
          { value: "every", label: "Every so often" },
        ]}
        onChange={turnTo}
      />
      <Switch>
        <Match when={props.value.kind === "once" && props.value}>
          {(once) => (
            <div class="sched-line">
              <input
                type="date"
                aria-label="Date"
                class="ui-field"
                value={dateOf(once().at)}
                min={dateOf(Date.now())}
                onInput={(e) => moment(e.currentTarget.value, timeOf(once().at))}
              />
              <input
                type="time"
                aria-label="Time"
                class="ui-field"
                value={timeOf(once().at)}
                onInput={(e) => moment(dateOf(once().at), e.currentTarget.value)}
              />
            </div>
          )}
        </Match>
        <Match when={props.value.kind === "days" && props.value}>
          {(days) => (
            <div class="sched-line">
              <fieldset class="sched-days" aria-label="Days">
                <For each={WEEK}>
                  {(day) => (
                    <button
                      type="button"
                      aria-label={dayName(day)}
                      title={dayName(day)}
                      aria-pressed={days().days.includes(day)}
                      onClick={() => {
                        const had = days().days;
                        const next = had.includes(day)
                          ? had.filter((d) => d !== day)
                          : [...had, day];
                        props.set({ ...days(), days: next });
                      }}
                    >
                      {dayName(day, "short").slice(0, 2)}
                    </button>
                  )}
                </For>
              </fieldset>
              <input
                type="time"
                aria-label="Time"
                class="ui-field"
                value={days().time}
                onInput={(e) =>
                  e.currentTarget.value && props.set({ ...days(), time: e.currentTarget.value })
                }
              />
            </div>
          )}
        </Match>
        <Match when={props.value.kind === "every" && props.value}>
          {(every) => {
            const unit = () => unitOf(every().minutes);
            const count = () => every().minutes / unit().value;
            return (
              <div class="sched-line">
                <input
                  type="number"
                  aria-label="How many"
                  class="ui-field sched-count"
                  min={unit().value === 1 ? 5 : 1}
                  max={unit().value === 1 ? 59 : 90}
                  value={count()}
                  onChange={(e) => {
                    const { valueAsNumber: n, min, max } = e.currentTarget;
                    const fits = Math.min(Number(max), Math.max(Number(min), Math.round(n) || 1));
                    e.currentTarget.value = String(fits);
                    props.set({ kind: "every", minutes: fits * unit().value });
                  }}
                />
                <select
                  class="ui-select"
                  aria-label="Unit"
                  onChange={(e) => {
                    const next = UNITS[e.currentTarget.selectedIndex] ?? UNITS[0];
                    const n = next.value === 1 ? Math.max(5, count()) : count();
                    props.set({ kind: "every", minutes: Math.min(n, 90) * next.value });
                  }}
                >
                  <For each={UNITS}>
                    {(u) => (
                      <option selected={u.value === unit().value}>
                        {count() === 1 ? u.one : u.many}
                      </option>
                    )}
                  </For>
                </select>
              </div>
            );
          }}
        </Match>
      </Switch>
    </div>
  );
}
