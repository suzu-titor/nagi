/**
 * MOCK BACKEND for the application rail. A browser tab has no pages of its own, so apps are
 * only names here. "?apps" starts with a rail that already holds a few, "?apps=right" on the
 * right. "?rail=hides" keeps the rail away until it is wanted, "?app=loading" keeps a page from
 * ever arriving, and "?app=error" fails to load it.
 */
import { emit } from "@tauri-apps/api/event";
import type { AppState } from "../lib/commands/apps";
import { APPS, type Apps, normalizeApps } from "../lib/prefs/apps";
import { type Handlers, start } from "./mock-tools";

const away = { autoHide: start.get("rail") === "hides" };

const app = (known: string | null, title: string, url: string) => ({
  id: `mock-app-${known ?? title.replace(/\W/g, "")}`,
  known,
  title,
  url,
});

export const mockApps: Apps = start.has("apps")
  ? normalizeApps({
      shown: true,
      ...away,
      side: start.get("apps") === "right" ? "right" : "left",
      items: [
        app("discord", "Discord", "https://discord.com/app"),
        app("telegram", "Telegram", "https://web.telegram.org/"),
        app("spotify", "Spotify", "https://open.spotify.com/"),
        app("github", "GitHub", "https://github.com/"),
        app("claude", "Claude", "https://claude.ai/"),
        app(null, "intranet.example.org", "https://intranet.example.org/"),
      ],
    })
  : { ...APPS, ...away };

export function appHandlers(): Handlers {
  const pages = new Map<string, AppState>();
  const page = (id: string): AppState => {
    let known = pages.get(id);
    if (!known) {
      known = {
        id,
        url: "",
        title: "",
        favicon: null,
        live: false,
        asleep: false,
        loading: false,
        ready: false,
        canGoBack: false,
        canGoForward: false,
        audible: false,
        popped: false,
        error: null,
      };
      pages.set(id, known);
    }
    return known;
  };
  const change = (id: string, patch: Partial<AppState>) => {
    Object.assign(page(id), patch);
    void emit("apps:state", { ...page(id) });
    return null;
  };
  return {
    apps_sync: ({ apps }) =>
      apps.map((entry) => {
        // One has a message waiting, to show how that looks.
        const waiting = entry.id === "mock-app-telegram";
        Object.assign(page(entry.id), waiting ? { live: true, title: "(2) Telegram" } : {});
        return { ...page(entry.id) };
      }),
    apps_open: ({ id }) =>
      change(id, {
        live: true,
        loading: start.get("app") === "loading",
        ready: start.get("app") !== "loading",
        error: start.get("app") === "error" ? { code: "offline", message: "No connection." } : null,
      }),
    apps_bounds: () => null,
    apps_hide: () => null,
    apps_snapshot: () => null,
    apps_reload: () => null,
    apps_back: () => null,
    apps_forward: () => null,
    apps_focus: () => null,
    apps_pop_out: ({ id }) => change(id, { popped: true }),
    apps_pop_in: ({ id }) => change(id, { popped: false }),
    apps_notification_clicked: () => null,
  };
}
