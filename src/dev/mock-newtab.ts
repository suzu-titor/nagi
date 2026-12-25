/** Made-up answers for the new tab page. Development only. */
import type { Weather } from "../lib/commands/newtab";
import type { Tab } from "../lib/contracts";
import { type Handlers, HOUR, id, now } from "./mock-tools";

const day = (ahead: number) => new Date(now + ahead * 24 * HOUR).toISOString().slice(0, 10);

const weather = (fahrenheit: boolean): Weather => {
  const t = (celsius: number) => (fahrenheit ? celsius * 1.8 + 32 : celsius);
  return {
    temperature: t(7),
    feelsLike: t(4),
    humidity: 81,
    wind: fahrenheit ? 11 : 18,
    code: 61,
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
  const lists = new Map<string, object>();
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
  };
}
