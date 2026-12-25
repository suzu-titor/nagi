/**
 * The new tab rows of Settings. They change the same page that Customize changes, so
 * neither can disagree with the other.
 */
import { Show } from "solid-js";
import { Button } from "../../ui";
import { Choice, Group, Row, Toggle } from "../settings/parts";
import { clockOptions, PRESET_NAMES, PRESETS } from "./clock-options";
import { addWidget, removeWidget, resetLayout, setOptions, widgetOf } from "./model";
import { TimerSettings, WeatherSettings } from "./WidgetSettings";

export function NewTabSettings() {
  const clock = () => widgetOf("clock");
  const search = () => widgetOf("search");
  const weather = () => widgetOf("weather");
  const timer = () => widgetOf("timer");
  const show = (kind: "clock" | "search", on: boolean) => {
    const known = widgetOf(kind);
    if (on) addWidget(kind);
    else if (known) removeWidget(known.id);
  };

  return (
    <Group
      title="The page"
      note="To move widgets, change the backdrop or save layouts, choose Customize on the new tab page."
    >
      <Toggle label="Clock" also="time" on={!!clock()} set={(on) => show("clock", on)} />
      <Show when={clock()}>
        {(widget) => {
          const options = () => clockOptions(widget().options);
          return (
            <>
              <Choice
                label="Clock style"
                also="analog digital dial"
                value={options().preset}
                options={PRESETS.map((value) => ({ value, label: PRESET_NAMES[value] }))}
                set={(preset) =>
                  void setOptions(widget().id, {
                    preset,
                    digital: preset === "dial" ? options().digital : preset,
                  })
                }
              />
              <Choice
                label="Hours"
                also="clock time 12 24"
                value={options().hours}
                options={[
                  { value: "system", label: "As Windows shows them" },
                  { value: "12", label: "12 hour" },
                  { value: "24", label: "24 hour" },
                ]}
                set={(hours) => void setOptions(widget().id, { hours })}
              />
              <Toggle
                label="Seconds"
                also="clock time"
                on={options().seconds}
                set={(seconds) => void setOptions(widget().id, { seconds })}
              />
              <Toggle
                label="Date under the clock"
                on={options().date}
                set={(date) => void setOptions(widget().id, { date })}
              />
            </>
          );
        }}
      </Show>
      <Toggle
        label="Search field on the page"
        also="search box"
        on={!!search()}
        set={(on) => show("search", on)}
      />
      <Show when={weather()}>{(widget) => <WeatherSettings widget={widget()} />}</Show>
      <Show when={timer()}>{(widget) => <TimerSettings widget={widget()} />}</Show>
      <Row
        label="Start over"
        note="Saved layouts stay."
        also="reset new tab page widgets backdrop wallpaper"
      >
        <Button onClick={resetLayout}>Reset new tab page</Button>
      </Row>
    </Group>
  );
}
