import { createSignal, For, Show } from "solid-js";
import { type Measure, type Part, shown, steps } from "./sums";

/**
 * One column for each day. The whole height of a day answers the pointer, and the arrow keys go
 * from day to day. Every number here is in the table as well.
 */
export function DayChart(props: { days: Part[]; measure: Measure; label: string }) {
  const [at, setAt] = createSignal<number | null>(null);
  const ticks = () => steps(Math.max(...props.days.map((d) => d[props.measure])), props.measure);
  const top = () => ticks().at(-1) || 1;
  const height = (value: number) => `${(value / top()) * 100}%`;
  const day = () => props.days[at() ?? -1];
  /** The first, the last, and a few on the way. */
  const named = (i: number) => {
    const last = props.days.length - 1;
    const every = props.days.length <= 7 ? 1 : Math.ceil(last / 4);
    return i === last || (i % every === 0 && last - i >= every * 0.7);
  };
  const onKey = (e: KeyboardEvent) => {
    const last = props.days.length - 1;
    const now = at() ?? last;
    const next = { ArrowLeft: now - 1, ArrowRight: now + 1, Home: 0, End: last }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setAt(Math.min(last, Math.max(0, next)));
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a chart, not a set of form fields
    <div
      class="use-chart"
      role="group"
      aria-label={`${props.label}. The arrow keys go from day to day.`}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys read out one day after another
      tabIndex={0}
      onKeyDown={onKey}
      onFocus={() => setAt((i) => i ?? props.days.length - 1)}
      onBlur={() => setAt(null)}
      onPointerLeave={() => setAt(null)}
    >
      <div class="use-axis" aria-hidden="true">
        <For each={ticks()}>
          {(tick) => (
            <span style={{ bottom: height(tick) }}>
              {tick === 0 ? "0" : shown(tick, props.measure)}
            </span>
          )}
        </For>
      </div>
      <div class="use-plot" aria-hidden="true">
        <For each={ticks()}>{(tick) => <hr style={{ bottom: height(tick) }} />}</For>
        <For each={props.days}>
          {(d, i) => (
            <div
              class="use-day"
              data-on={at() === i() ? "" : undefined}
              onPointerEnter={() => setAt(i())}
            >
              <i style={{ height: height(d[props.measure]) }} />
              <Show when={named(i())}>
                <small data-end={i() === props.days.length - 1 ? "" : undefined}>{d.name}</small>
              </Show>
            </div>
          )}
        </For>
      </div>
      <p class="use-said" role="status">
        <Show when={day()} fallback={<span>Point at a day to read it.</span>}>
          {(d) => (
            <>
              <strong>{shown(d()[props.measure], props.measure)}</strong> on {d().name}
            </>
          )}
        </Show>
      </p>
    </div>
  );
}

/** The parts of the whole by name, on one baseline. */
export function PartBars(props: { parts: Part[]; measure: Measure }) {
  const most = () => Math.max(1, ...props.parts.map((p) => p[props.measure]));
  return (
    <ul class="use-parts">
      <For each={props.parts}>
        {(p) => (
          <li>
            <span title={p.name}>{p.name}</span>
            <div>
              <i style={{ width: `${(p[props.measure] / most()) * 100}%` }} />
            </div>
            <strong>
              {props.measure === "tokens" && p.unknown === p.messages
                ? "Not told"
                : shown(p[props.measure], props.measure)}
            </strong>
          </li>
        )}
      </For>
    </ul>
  );
}
