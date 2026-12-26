/** Mock backend for the welcome: other browsers and password managers. Development only. */
import { emit } from "@tauri-apps/api/event";
import type { PasswordsStatus } from "../lib/commands/system";
import type { Settings } from "../lib/contracts";
import type { Keeper } from "../lib/prefs/use";
import { type Handlers, start } from "./mock-tools";

let status: PasswordsStatus = { keeper: "none", stage: "idle" };
let timer: ReturnType<typeof setInterval> | undefined;

/** Pretends to download the chosen manager. */
export function followKeeper(keeper: Keeper): void {
  if (keeper === status.keeper) return;
  clearInterval(timer);
  const tell = (now: PasswordsStatus) => {
    status = now;
    void emit("passwords:changed", now);
  };
  if (keeper === "none" || keeper === "nagi") {
    tell({ keeper, stage: "idle" });
    return;
  }
  let percent = 0;
  tell({ keeper, stage: "fetching", percent });
  timer = setInterval(() => {
    percent += 7;
    if (percent < 100) return tell({ keeper, stage: "fetching", percent });
    clearInterval(timer);
    tell({ keeper, stage: "here", version: "2026.11.2" });
  }, 200);
}

/** A plain round mark, since the real ones belong to their browsers. */
const icon = (color: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><circle cx="14" cy="14" r="12.5" fill="${color}"/><circle cx="14" cy="14" r="5" fill="#fff"/></svg>`,
  )}`;

const BROUGHT: [string, string, string[]][] = [
  ["Tide tables", "https://ocean.example.org/tides", ["Bookmarks bar"]],
  ["Harbour webcam", "https://harbour.example.com/live", ["Bookmarks bar"]],
  ["Sourdough, slowly", "https://bread.example.com/slow", ["Bookmarks bar", "Kitchen"]],
  ["Lemon tart", "https://bread.example.com/tart", ["Bookmarks bar", "Kitchen"]],
  ["Night trains", "https://trains.example.net/night", ["Travel"]],
  ["Porto on foot", "https://travel.example.net/porto", ["Travel", "Portugal"]],
];

export function firstRunHandlers(
  settings: () => Settings,
  add: (title: string, url: string, folder: string[]) => void,
): Handlers {
  let known = false;
  const bring = (bookmarks: boolean, visits: number) => {
    const had = known;
    if (bookmarks && !had) for (const mark of BROUGHT) add(...mark);
    known ||= bookmarks;
    return {
      bookmarks: bookmarks && !had ? BROUGHT.length : 0,
      known: bookmarks && had ? BROUGHT.length : 0,
      visits,
    };
  };
  return {
    bring_sources: () =>
      start.get("others") === "none"
        ? []
        : [
            {
              ...{ id: "firefox:1", browser: "Firefox", profile: null, bookmarks: 214 },
              icon: icon("#d9682f"),
            },
            {
              ...{ id: "chrome:a", browser: "Chrome", profile: "Work", bookmarks: 38 },
              icon: icon("#3f8f5a"),
            },
            {
              ...{ id: "chrome:b", browser: "Chrome", profile: "Home", bookmarks: 0 },
              icon: icon("#3f8f5a"),
            },
          ],
    bring_take: ({ what }) => bring(what.bookmarks, what.history ? 1843 : 0),
    bring_file: () => bring(true, 0),
    passwords_status: () => status,
    passwords_retry: () => {
      const { passwords } = settings().privacy;
      status = { keeper: "none", stage: "idle" };
      followKeeper(passwords);
      return status;
    },
    passwords_open: () => null,
    passwords_forget: () => null,
  };
}
