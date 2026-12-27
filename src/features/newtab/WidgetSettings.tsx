/** The choices for the widget that is selected. */

import { Match, Show, Switch } from "solid-js";
import { isWindows } from "../../lib/platform";
import type { Widget } from "../../lib/prefs/newtab";
import { Button } from "../../ui";
import { Choice, Row, Slider, Toggle } from "../settings/parts";
import { CalendarSettings } from "./CalendarSettings";
import { ClockSettings } from "./ClockSettings";
import { usePage } from "./context";
import { change, removeWidget, setOptions, showChange, TITLES } from "./model";
import { PlaceSearch } from "./PlaceSearch";
import { timerOptions } from "./timer";
import { weatherOptions } from "./weather";

export function WeatherSettings(props: { widget: Widget }) {
  const options = () => weatherOptions(props.widget.options);
  return (
    <>
      <Row
        label="Place"
        also="weather city location"
        note={
          options().place
            ? `${options().place?.name}${options().place?.area ? `, ${options().place?.area}` : ""}`
            : "No place chosen yet."
        }
        wide
      >
        <PlaceSearch onChoose={(place) => void setOptions(props.widget.id, { place })} />
      </Row>
      <Choice
        label="Temperature"
        also="weather celsius fahrenheit"
        value={options().fahrenheit ? "f" : "c"}
        options={[
          { value: "c", label: "Celsius, km/h" },
          { value: "f", label: "Fahrenheit, mph" },
        ]}
        set={(v) => void setOptions(props.widget.id, { fahrenheit: v === "f" })}
      />
    </>
  );
}

export function TimerSettings(props: { widget: Widget }) {
  const options = () => timerOptions(props.widget.options);
  const minutes = (label: string, key: "focus" | "rest", value: () => number, max: number) => (
    <Slider
      label={label}
      also="timer pomodoro"
      value={value()}
      min={1}
      max={max}
      step={1}
      shown={`${value()} min`}
      preview={(v) =>
        showChange(props.widget.id, { options: { ...props.widget.options, [key]: v } })
      }
      set={(v) => void setOptions(props.widget.id, { [key]: v })}
    />
  );
  return (
    <>
      {minutes("Focus", "focus", () => options().focus, 90)}
      {minutes("Break", "rest", () => options().rest, 30)}
      <Toggle
        label="Sound when time is over"
        also="timer alarm"
        on={options().sound}
        set={(sound) => void setOptions(props.widget.id, { sound })}
      />
    </>
  );
}

export function WidgetSettings(props: { widget: Widget }) {
  const page = usePage();
  const widget = () => props.widget;
  return (
    <div class="nt-options">
      <Switch>
        <Match when={widget().kind === "clock"}>
          <ClockSettings widget={widget()} />
        </Match>
        <Match when={widget().kind === "weather"}>
          <WeatherSettings widget={widget()} />
        </Match>
        <Match when={widget().kind === "calendar" && isWindows()}>
          <CalendarSettings newTab={async (url) => page.shell.newTab(url)} />
        </Match>
        <Match when={widget().kind === "timer"}>
          <TimerSettings widget={widget()} />
        </Match>
      </Switch>
      <Show when={widget().kind !== "search"}>
        <Slider
          label="Background"
          value={widget().fill}
          min={0}
          max={1}
          step={0.05}
          shown={widget().fill ? `${Math.round(widget().fill * 100)}%` : "None"}
          preview={(fill) => showChange(widget().id, { fill })}
          set={(fill) => void change(widget().id, { fill })}
        />
      </Show>
      <Button kind="quiet" icon="trash" onClick={() => removeWidget(widget().id)}>
        Remove {TITLES[widget().kind].toLowerCase()}
      </Button>
    </div>
  );
}
