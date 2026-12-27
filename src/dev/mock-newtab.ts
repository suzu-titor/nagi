/** Made-up answers for the new tab page. Development only. */

import { join, SIZES } from "../features/newtab/grid";
import type { Weather } from "../lib/commands/newtab";
import type { Tab } from "../lib/contracts";
import { NEW_TAB, type NewTabPrefs, type Widget, type WidgetKind } from "../lib/prefs/newtab";
import { calendarHandlers } from "./mock-calendar";
import { type Handlers, HOUR, id, now, start } from "./mock-tools";

/** A little north and east, so that its sun keeps to the clock of whoever looks. */
export const HARBOUR = {
  name: "Harbour Town",
  area: "Example County",
  latitude: 44,
  longitude: -new Date().getTimezoneOffset() / 4,
};

/** Any weather by name, with the code Open-Meteo has for it. */
const CODES: Record<string, number> = {
  ...{ clear: 0, cloudy: 2, overcast: 3, fog: 45, rain: 61, heavy: 65, snow: 73, thunder: 95 },
};

/** The first page with widgets added one after another, each where Nagi puts it. */
const ADDED: WidgetKind[] = ["weather", "tasks", "notebooks", "agents", "calendar", "bookmarks"];
export const FILLED: NewTabPrefs = {
  ...NEW_TAB,
  current: {
    ...NEW_TAB.current,
    widgets: ADDED.reduce<Widget[]>((on, kind) => {
      const size = SIZES[kind].start;
      const place = { name: "Harbour Town", latitude: 51.5, longitude: -0.12 };
      const options = kind === "weather" ? { place } : {};
      return join(on, { id: kind, kind, x: 0, y: 0, ...size, fill: 0, options });
    }, NEW_TAB.current.widgets),
  },
};
/** The page with another clock, on a 12 hour one, where am and pm need a place too. */
export const withFace = (page: NewTabPrefs, preset: string | null): NewTabPrefs =>
  preset
    ? {
        ...page,
        current: {
          ...page.current,
          widgets: page.current.widgets.map((w) =>
            w.kind === "clock" ? { ...w, options: { preset, hours: "12" } } : w,
          ),
        },
      }
    : page;

export const withSky = (page: NewTabPrefs, on: boolean): NewTabPrefs =>
  on
    ? { ...page, current: { ...page.current, backdrop: { ...page.current.backdrop, kind: "sky" } } }
    : page;

const TASKS = {
  active: "list",
  lists: [
    {
      id: "list",
      name: "This week",
      tasks: [
        { id: "t1", text: "Check the tide table against the harbour log", done: false },
        { id: "t2", text: "Order charts for the north coast", done: false },
        { id: "t3", text: "Write to the station about its gaps", done: true },
      ],
    },
  ],
};

const day = (ahead: number) => new Date(now + ahead * 24 * HOUR).toISOString().slice(0, 10);

const weather = (fahrenheit: boolean): Weather => {
  const t = (celsius: number) => (fahrenheit ? celsius * 1.8 + 32 : celsius);
  return {
    temperature: t(7),
    feelsLike: t(4),
    humidity: 81,
    wind: Number(start.get("wind") ?? 18) * (fahrenheit ? 0.62 : 1),
    code: CODES[start.get("weather") ?? ""] ?? 61,
    isDay: true,
    days: [0, 2, 3, 71, 1].map((code, i) => ({
      date: day(i),
      code,
      high: t(9 - i),
      low: t(3 - i),
    })),
    fetchedAt: now,
    problem: null,
  };
};

export function newtabHandlers(closed: readonly Tab[]): Handlers {
  const lists = new Map<string, object>([["tasks", TASKS]]);
  const pictures = new Map<string, Uint8Array>();
  return {
    newtab_locale: () => ({ firstDay: 1, hour12: false }),
    newtab_closed: ({ workspaceId }) =>
      closed
        .filter((t) => t.workspaceId === workspaceId && t.url.startsWith("http"))
        .map((t, i) => ({ id: t.id, url: t.url, title: t.title, closedAt: now - i * HOUR }))
        .reverse(),
    newtab_list_read: ({ kind }) => lists.get(kind) ?? null,
    newtab_list_write: ({ kind, value }) => {
      lists.set(kind, structuredClone(value));
      return null;
    },
    newtab_picture_save: (bytes) => {
      const name = `${id("picture")}.jpg`;
      pictures.set(name, bytes);
      return name;
    },
    newtab_picture_read: ({ name }) => new Uint8Array(pictures.get(name) ?? []).buffer,
    newtab_picture_prune: () => null,
    newtab_places: ({ query }) =>
      query.toLowerCase().startsWith("harbour")
        ? [
            { name: "Harbour Town", area: "Example County", latitude: 51.5, longitude: -0.12 },
            { name: "Harbour Point", area: "Example Coast", latitude: 44.6, longitude: -63.6 },
          ]
        : [],
    newtab_weather: ({ fahrenheit }) => weather(fahrenheit),
    ...calendarHandlers(),
  };
}
