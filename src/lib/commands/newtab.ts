/**
 * What the widgets of a new tab need: pictures, weather and lists. Command name -> [arguments, result],
 * as in `../contracts.ts`, which includes these.
 */

export interface LocaleInfo {
  /** The day Windows starts a week on, 0 for Sunday. */
  firstDay: number;
  hour12: boolean;
}

export interface ClosedTab {
  id: string;
  url: string;
  title: string;
  closedAt: number;
}

/** Each is one JSON object in a file of its own. */
export type ListKind = "notes" | "tasks" | "timer";

export interface Place {
  name: string;
  /** The wider area and country. */
  area: string;
  latitude: number;
  longitude: number;
}

export interface WeatherDay {
  /** "2026-12-25", in the place's own time. */
  date: string;
  code: number;
  high: number;
  low: number;
}

export interface Weather {
  temperature: number;
  feelsLike: number;
  humidity: number;
  /** km/h, or mph with Fahrenheit. */
  wind: number;
  /** A WMO weather code. */
  code: number;
  isDay: boolean;
  days: WeatherDay[];
  fetchedAt: number;
  /** Why this is an old answer, when asking again did not work. */
  problem: string | null;
}

export interface NewTabCommands {
  newtab_locale: [undefined, LocaleInfo];
  /** Pages closed in this project, newest first. `tab_reopen` with an id brings one back. */
  newtab_closed: [{ workspaceId: string }, ClosedTab[]];
  newtab_list_read: [{ kind: ListKind }, unknown];
  newtab_list_write: [{ kind: ListKind; value: object }, null];
  /** A JPEG, PNG or WebP of at most 8 MB. Returns the name it is kept under. */
  newtab_picture_save: [Uint8Array, string];
  newtab_picture_read: [{ name: string }, ArrayBuffer];
  /** Removes pictures that are not named. */
  newtab_picture_prune: [{ keep: string[] }, null];
  newtab_places: [{ query: string }, Place[]];
  /** With `fetch` false, only what is kept, so nothing waits for the network. */
  newtab_weather: [
    { latitude: number; longitude: number; fahrenheit: boolean; fetch: boolean },
    Weather | null,
  ];
}

// biome-ignore lint/suspicious/noEmptyInterface: the new tab page has no events
export interface NewTabEvents {}
