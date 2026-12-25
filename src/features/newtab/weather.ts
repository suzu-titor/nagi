/** The weather for the chosen place: what is kept at once, a new answer after. */
import { createSignal } from "solid-js";
import type { Place, Weather } from "../../lib/commands/newtab";
import { AppError, call } from "../../lib/ipc";
import { field } from "../../lib/prefs/fill";

export interface WeatherOptions {
  place: Place | null;
  fahrenheit: boolean;
}

export function weatherOptions(raw: Record<string, unknown> = {}): WeatherOptions {
  const place = raw.place;
  const [name, latitude, longitude] = ["name", "latitude", "longitude"].map((k) => field(place, k));
  const area = field(place, "area");
  return {
    place:
      typeof name === "string" && typeof latitude === "number" && typeof longitude === "number"
        ? { name, latitude, longitude, area: typeof area === "string" ? area : "" }
        : null,
    fahrenheit:
      typeof raw.fahrenheit === "boolean" ? raw.fahrenheit : navigator.language === "en-US",
  };
}

export interface Report {
  weather: Weather | null;
  problem: string | null;
  asking: boolean;
}
const NOTHING: Report = { weather: null, problem: null, asking: false };
const [reports, setReports] = createSignal<Record<string, Report>>({});

const key = (o: WeatherOptions) => `${o.place?.latitude},${o.place?.longitude},${o.fahrenheit}`;

export const reportFor = (options: WeatherOptions): Report => reports()[key(options)] ?? NOTHING;

const update = (at: string, patch: Partial<Report>) =>
  setReports((all) => ({ ...all, [at]: { ...(all[at] ?? NOTHING), ...patch } }));

/** `fetch` false only reads what is kept, which needs no network. */
export async function loadWeather(options: WeatherOptions, fetch: boolean): Promise<void> {
  const { place, fahrenheit } = options;
  if (!place) return;
  const at = key(options);
  if (fetch) update(at, { asking: true });
  try {
    const weather = await call("newtab_weather", {
      latitude: place.latitude,
      longitude: place.longitude,
      fahrenheit,
      fetch,
    });
    update(at, {
      ...(weather ? { weather, problem: weather.problem } : {}),
      ...(fetch ? { asking: false } : {}),
    });
  } catch (cause) {
    update(at, {
      asking: false,
      problem: cause instanceof AppError ? cause.message : "Couldn't get the weather.",
    });
  }
}

export const forgetReports = () => setReports({});
