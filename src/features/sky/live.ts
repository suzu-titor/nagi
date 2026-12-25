/** The sky as it is now: the clock, the chosen place and its weather, turned into paint. */
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { settings } from "../../lib/app-state";
import type { Place } from "../../lib/commands/newtab";
import type { Settings } from "../../lib/contracts";
import type { Theme } from "../../lib/theme";
import { loadWeather, reportFor, type WeatherOptions, weatherOptions } from "../newtab/weather";
import { look, shownTheme, solidly } from "../themes/appearance";
import { HOLIDAY, themeFor } from "../themes/presets";
import { themeVars } from "../themes/vars";
import { painting } from "./clouds";
import { isDark, type SkyPaint, skyPaint } from "./palette";
import { type Scene, sceneFor, weatherNow } from "./scene";
import { isFestive } from "./season";

const MINUTE = 60_000;
const AGAIN = 15 * MINUTE;

/** The widget's place, or the one chosen in Settings. Nagi never works out one by itself. */
export function skyWeather(from: Settings | null): WeatherOptions {
  const layouts = from ? [from.newTab.current, ...from.newTab.saved] : [];
  const widgets = layouts.flatMap((l) => l.widgets.filter((w) => w.kind === "weather"));
  const chosen = widgets.map((w) => weatherOptions(w.options)).find((o) => o.place);
  return chosen ?? { ...weatherOptions(widgets[0]?.options), place: from?.sky.place ?? null };
}

export interface LiveSky {
  /** False for the plain start screen. */
  shown: () => boolean;
  scene: () => Scene;
  paint: () => SkyPaint;
  festive: () => boolean;
  /** The theme whose things the start screen wears: the dark one, once it is dark. */
  worn: () => Theme;
  /** Its variables, when they are not already the window's. */
  vars: () => Record<string, string> | undefined;
}

/** The theme for the dark hours of someone who wears a light one. */
function nightOf(day: Theme): Theme {
  const eve = HOLIDAY.find((t) => t.base === "dark");
  if (isFestive(day) && eve) return eve;
  return themeFor("dark", look().darkTheme, settings()?.customThemes ?? []);
}

/**
 * @param wears whether the page under the sky changes into its night things. The new tab
 *              page keeps the window's own, and only its bare words take the sky's ink.
 */
export function useSky(active: () => boolean, wears = true): LiveSky {
  const [time, setTime] = createSignal(Date.now());
  const mode = () => settings()?.greeting ?? "sky";
  const follows = createMemo(() => active() && (!wears || mode() === "sky"));

  // Once a minute while it can be seen, and at once when it can be seen again.
  createEffect(() => {
    if (!active()) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const tick = () => setTime(Date.now());
    const watch = () => {
      clearInterval(timer);
      timer = undefined;
      if (document.hidden) return;
      tick();
      timer = setInterval(tick, MINUTE);
    };
    watch();
    document.addEventListener("visibilitychange", watch);
    onCleanup(() => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", watch);
    });
  });

  const options = createMemo(() => skyWeather(settings()));
  const key = () => {
    const { place, fahrenheit } = options();
    return follows() && place ? `${place.latitude},${place.longitude},${fahrenheit}` : "";
  };
  createEffect(
    on(key, (at) => {
      if (!at) return;
      const now = options();
      let asked = 0;
      const ask = () => {
        if (document.hidden || Date.now() - asked < AGAIN) return;
        asked = Date.now();
        void loadWeather(now, true);
      };
      void loadWeather(now, false);
      // The network waits until the screen has been painted.
      const first = setTimeout(ask, 400);
      const again = setInterval(ask, MINUTE);
      document.addEventListener("visibilitychange", ask);
      onCleanup(() => {
        clearTimeout(first);
        clearInterval(again);
        document.removeEventListener("visibilitychange", ask);
      });
    }),
  );

  const festive = createMemo(() => isFestive(shownTheme()));
  const place = (): Place | null => options().place;
  const scene = createMemo(() =>
    sceneFor({
      time: time(),
      place: place(),
      weather: follows()
        ? weatherNow(reportFor(options()).weather, options().fahrenheit, time())
        : null,
      alwaysDay: wears && mode() === "day",
      festive: festive(),
    }),
  );
  const night = createMemo(() => isDark(scene()) && shownTheme().base === "light");
  const worn = createMemo(() => (night() ? nightOf(shownTheme()) : shownTheme()));
  return {
    shown: () => !wears || mode() !== "plain",
    scene,
    festive,
    worn,
    paint: createMemo(() => skyPaint(scene(), worn(), shownTheme())),
    vars: createMemo(() =>
      wears && night() && mode() !== "plain" ? themeVars(worn(), look(), solidly()) : undefined,
    ),
  };
}

/**
 * Before the first screen: the last weather, so the sky does not turn under your eyes. The
 * clouds are only sent for. They come up out of the sky if they are late, and the window
 * does not wait for them.
 */
export async function prepareSky(): Promise<void> {
  const now = settings();
  if (!now || now.greeting === "plain") return;
  for (const name of ["bank", "deck"] as const) void painting(name).catch(() => {});
  if (now.greeting !== "sky") return;
  const enough = new Promise((done) => setTimeout(done, 300));
  await Promise.race([loadWeather(skyWeather(now), false), enough]).catch(() => {});
}
