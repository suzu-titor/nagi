import { createMemo, createUniqueId, For, Match, Show, Switch } from "solid-js";
import type { Widget } from "../../../lib/prefs/newtab";
import { FONT_STACKS } from "../../themes/vars";
import { figures } from "../backdrop";
import { type ClockOptions, clockOptions, dateText } from "../clock-options";
import { usePage } from "../context";
import { createNow, useLocale } from "../now";
import { dayPassed, hourText, pad, spoken, weekNumber } from "../words";
import { Rolling } from "./Rolling";

/** The same place on the dial, reached the short way round, so no hand runs back at the hour. */
function onward(part: () => number): () => string {
  const turned = createMemo<number>((before) => {
    const to = part() * 360;
    if (before === undefined) return to;
    const by = (((to - before) % 360) + 540) % 360;
    return before + by - 180;
  });
  return () => `${turned()}deg`;
}

/** Twelve ticks and hands as fine as a hair. No numbers, no rim. */
function Dial(props: { now: Date; seconds: boolean; label: string }) {
  const turn = (part: number) => `rotate(${part * 360} 50 50)`;
  const hour = () => ((props.now.getHours() % 12) + props.now.getMinutes() / 60) / 12;
  const minute = () =>
    (props.now.getMinutes() + (props.seconds ? props.now.getSeconds() / 60 : 0)) / 60;
  const hands = {
    hour: onward(hour),
    minute: onward(minute),
    second: onward(() => props.now.getSeconds() / 60),
  };
  return (
    <svg class="nt-dial" viewBox="0 0 100 100" role="img" aria-label={props.label}>
      <For each={Array.from({ length: 12 }, (_, i) => i)}>
        {(i) => (
          <line
            class="nt-tick"
            data-quarter={i % 3 === 0 ? "" : undefined}
            x1="50"
            y1="1.5"
            x2="50"
            y2={i % 3 === 0 ? "10" : "7"}
            transform={turn(i / 12)}
          />
        )}
      </For>
      <line
        class="nt-hand"
        data-hand="hour"
        x1="50"
        y1="54"
        x2="50"
        y2="24"
        style={{ rotate: hands.hour() }}
      />
      <line
        class="nt-hand"
        data-hand="minute"
        x1="50"
        y1="56"
        x2="50"
        y2="7"
        style={{ rotate: hands.minute() }}
      />
      <Show when={props.seconds}>
        <line
          class="nt-hand"
          data-hand="second"
          x1="50"
          y1="60"
          x2="50"
          y2="5"
          style={{ rotate: hands.second() }}
        />
      </Show>
      <circle cx="50" cy="50" r="1.6" />
    </svg>
  );
}

/** One preset's drawing of a moment. The preset chooser shows it small. */
export function ClockFace(props: {
  options: ClockOptions;
  now: Date;
  hour12: boolean;
  colour?: string;
  opacity?: number;
}) {
  const options = () => props.options;
  const stack = () => {
    const { font } = options();
    return font === "preset" ? undefined : FONT_STACKS[font];
  };
  const hours = () => (options().hours === "system" ? props.hour12 : options().hours === "12");
  const hour = () => hourText(props.now.getHours(), hours());
  const minute = () => pad(props.now.getMinutes());
  const half = () => (props.now.getHours() < 12 ? "am" : "pm");
  const plain = () => `${hour()}:${minute()}${hours() ? ` ${half()}` : ""}`;
  const date = () => dateText(props.now, options().dateFormat);
  const iso = createUniqueId();
  const Seconds = () => (
    <Show when={options().seconds}>
      <span class="nt-seconds">
        <Rolling text={pad(props.now.getSeconds())} />
      </span>
    </Show>
  );
  const Half = () => (
    <Show when={hours()}>
      <span class="nt-half">
        <Rolling text={half()} by="word" />
      </span>
    </Show>
  );
  const Line = () => (
    <p class="nt-time">
      <time class="nt-figures" datetime={props.now.toISOString()} id={iso}>
        <Rolling text={`${hour()}:${minute()}`} />
      </time>
      <span class="nt-small">
        <Seconds />
        <Half />
      </span>
    </p>
  );
  const Under = () => (
    <Show when={options().date}>
      <p class="nt-date">
        <Rolling text={date()} by="word" />
      </p>
    </Show>
  );
  return (
    <div
      class="nt-face"
      data-preset={options().preset}
      data-date={options().date ? "" : undefined}
      data-font={options().font === "preset" ? undefined : options().font}
      style={{
        "--clock-size": options().size,
        "--clock-font": stack(),
        "--clock-weight": options().weight || undefined,
        "--clock-ink": props.colour,
        "--clock-opacity": props.opacity ?? 1,
      }}
    >
      <Switch
        fallback={
          <>
            <Line />
            <Under />
          </>
        }
      >
        <Match when={options().preset === "stacked"}>
          <p class="nt-stack">
            <time class="nt-figures" datetime={props.now.toISOString()}>
              <span>
                <Rolling text={pad(Number(hour()))} />
              </span>
              <span>
                <Rolling text={minute()} />
              </span>
            </time>
            {/* Beside the minutes, as on every other face, and out of the figures' way. */}
            <span class="nt-small">
              <Seconds />
              <Half />
            </span>
          </p>
          <Under />
        </Match>
        <Match when={options().preset === "dial"}>
          <Dial now={props.now} seconds={options().seconds} label={plain()} />
          <Under />
        </Match>
        <Match when={options().preset === "spoken"}>
          <p class="nt-figures nt-said">
            <time datetime={props.now.toISOString()}>
              <Rolling text={spoken(props.now.getHours(), props.now.getMinutes())} by="whole" />
            </time>
          </p>
          <Under />
        </Match>
        <Match when={options().preset === "daylight"}>
          <div class="nt-daylight">
            <Line />
            <div
              class="nt-day-line"
              role="img"
              aria-label={`${Math.floor(dayPassed(props.now) * 100)}% of the day has passed`}
            >
              <i style={{ width: `${dayPassed(props.now) * 100}%` }} />
            </div>
            <Under />
          </div>
        </Match>
        <Match when={options().preset === "ledger"}>
          <div class="nt-ledger">
            <Line />
            <Show when={options().date}>
              <p class="nt-date">Week {weekNumber(props.now)}</p>
              <p class="nt-date">{date()}</p>
            </Show>
          </div>
        </Match>
      </Switch>
    </div>
  );
}

export function Clock(props: { widget: Widget }) {
  const page = usePage();
  const locale = useLocale();
  const options = createMemo(() => clockOptions(props.widget.options));
  const now = createNow(() => options().seconds);
  const tone = createMemo(() => {
    const { color, opacity } = options();
    if (!color && opacity === 1) return null;
    const under = page.under();
    return color ? figures(color, opacity, under) : null;
  });
  return (
    <div class="nt-clock" data-x={options().alignX} data-y={options().alignY}>
      <ClockFace
        options={options()}
        now={now()}
        hour12={locale().hour12}
        colour={tone()?.colour}
        opacity={tone()?.opacity ?? options().opacity}
      />
    </div>
  );
}
