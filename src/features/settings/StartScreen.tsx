import { createSignal, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import type { Place } from "../../lib/commands/newtab";
import type { GreetingSky } from "../../lib/prefs/sky";
import { Button } from "../../ui";
import { setOptions, widgetOf } from "../newtab/model";
import { PlaceSearch } from "../newtab/PlaceSearch";
import { saveSection, saveSettings } from "../shell/data";
import { skyWeather } from "../sky";
import { Choice, Group, Row } from "./parts";
import "../newtab/newtab.css";

const SKIES: { value: GreetingSky; label: string }[] = [
  { value: "sky", label: "Follows the time and weather" },
  { value: "time", label: "Follows the time" },
  { value: "day", label: "Always day" },
  { value: "plain", label: "Plain" },
];

export function StartScreen() {
  const [searching, setSearching] = createSignal(false);
  const place = () => skyWeather(settings()).place;
  const named = (p: Place) => (p.area ? `${p.name}, ${p.area}` : p.name);
  /** One place for the sky and the weather widget, whichever of them asked for it. */
  const choose = async (chosen: Place) => {
    setSearching(false);
    const widget = widgetOf("weather");
    await saveSection("sky", { place: chosen });
    if (widget) await setOptions(widget.id, { place: chosen });
  };
  /** Only a place that was chosen here. The widget keeps its own until it is changed there. */
  const own = () => settings()?.sky.place && !widgetOf("weather");
  return (
    <Group title="Start screen">
      <Choice
        label="Sky"
        also="greeting background welcome day night weather rain snow plain grey"
        value={settings()?.greeting ?? "sky"}
        options={SKIES}
        set={(greeting) => void saveSettings({ greeting })}
      />
      <Show when={(settings()?.greeting ?? "sky") === "sky"}>
        <Row
          label="Place"
          also="sky weather city location"
          note={
            place()
              ? `${named(place() as Place)}. The same as in the weather widget.`
              : "Without one, the sky follows the clock and stays clear."
          }
          wide={searching()}
        >
          <Show
            when={searching()}
            fallback={
              <>
                <Button onClick={() => setSearching(true)}>
                  {place() ? "Choose another place" : "Choose a place"}
                </Button>
                <Show when={own()}>
                  <Button kind="quiet" onClick={() => void saveSection("sky", { place: null })}>
                    Forget it
                  </Button>
                </Show>
              </>
            }
          >
            <PlaceSearch onChoose={(p) => void choose(p)} />
            <Button kind="quiet" onClick={() => setSearching(false)}>
              Cancel
            </Button>
          </Show>
        </Row>
      </Show>
    </Group>
  );
}
