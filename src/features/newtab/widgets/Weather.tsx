import { createEffect, createMemo, For, on, onCleanup, Show } from "solid-js";
import type { Widget } from "../../../lib/prefs/newtab";
import { Button } from "../../../ui";
import { usePage } from "../context";
import { setOptions } from "../model";
import { PlaceSearch } from "../PlaceSearch";
import { loadWeather, reportFor, weatherOptions } from "../weather";
import { weatherWords } from "../weather-words";
import { SkyIcon } from "./SkyIcon";

const AGAIN = 15 * 60_000;
/** Its data is free to use as long as it is named. */
const SOURCE = "https://open-meteo.com/";

export function WeatherWidget(props: { widget: Widget }) {
  const page = usePage();
  const options = createMemo(() => weatherOptions(props.widget.options));
  const report = () => reportFor(options());
  const at = createMemo(() => {
    const { place, fahrenheit } = options();
    return place ? `${place.latitude},${place.longitude},${fahrenheit}` : "";
  });

  createEffect(
    on(at, (place) => {
      if (!place) return;
      const now = options();
      void loadWeather(now, false);
      // The network waits until the page has been painted.
      const idle = typeof requestIdleCallback === "function";
      const ask = () => void loadWeather(now, true);
      const first = idle ? requestIdleCallback(ask, { timeout: 2000 }) : setTimeout(ask, 200);
      const again = setInterval(ask, AGAIN);
      onCleanup(() => {
        clearInterval(again);
        if (idle) cancelIdleCallback(first as number);
        else clearTimeout(first);
      });
    }),
  );

  const degrees = (value: number) => `${Math.round(value)}°`;
  const dayName = (date: string) =>
    new Date(`${date}T12:00`).toLocaleDateString([], { weekday: "short" });
  const asOf = (time: number) =>
    new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  return (
    <div class="nt-weather">
      <Show
        when={options().place}
        fallback={
          <>
            <header class="nt-head">
              <h3>Weather</h3>
            </header>
            <PlaceSearch onChoose={(place) => void setOptions(props.widget.id, { place })} />
          </>
        }
      >
        {(place) => (
          <Show
            when={report().weather}
            fallback={
              <div class="nt-waiting">
                <h3>{place().name}</h3>
                <p role="status">{report().problem ?? "Getting the weather"}</p>
                <Show when={report().problem}>
                  <Button onClick={() => void loadWeather(options(), true)}>Try again</Button>
                </Show>
              </div>
            }
          >
            {(weather) => {
              const words = () => weatherWords(weather().code, weather().isDay);
              return (
                <>
                  <div class="nt-now">
                    <SkyIcon sky={words().sky} size={40} />
                    <p class="nt-degrees">{degrees(weather().temperature)}</p>
                    <div>
                      <h3>{place().name}</h3>
                      <p>{words().said}</p>
                    </div>
                  </div>
                  <p class="nt-feel">
                    Feels like {degrees(weather().feelsLike)}. Wind {Math.round(weather().wind)}{" "}
                    {options().fahrenheit ? "mph" : "km/h"}.{" "}
                    <button
                      type="button"
                      class="nt-credit"
                      onClick={() => void page.shell.navigate(SOURCE, page.tabId())}
                    >
                      Data by Open-Meteo
                    </button>
                  </p>
                  <ul class="nt-days" aria-label="Coming days">
                    <For each={weather().days.slice(0, 5)}>
                      {(day) => (
                        <li>
                          <span>{dayName(day.date)}</span>
                          <SkyIcon sky={weatherWords(day.code).sky} size={20} />
                          <span class="ui-hidden">{weatherWords(day.code).said}</span>
                          <span>
                            {degrees(day.high)} <small>{degrees(day.low)}</small>
                          </span>
                        </li>
                      )}
                    </For>
                  </ul>
                  <Show when={report().problem}>
                    <p class="nt-stale" role="status">
                      From {asOf(weather().fetchedAt)}. {report().problem}
                    </p>
                  </Show>
                </>
              );
            }}
          </Show>
        )}
      </Show>
    </div>
  );
}
