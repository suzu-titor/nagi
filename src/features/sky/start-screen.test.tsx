// @vitest-environment jsdom
/** The start screen by night and by day, its settings, and the line about Christmas. */
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSettings, settings, setWorkspace, setWorkspaces } from "../../lib/app-state";
import type { Weather } from "../../lib/commands/newtab";
import type { Settings } from "../../lib/contracts";
import { normalizeSettings, SETTINGS } from "../../lib/settings";
import { ToastHost } from "../../ui";
import { forgetReports } from "../newtab/weather";
import { StartScreen } from "../settings/StartScreen";
import { Greeting } from "../shell";
import { ThemeSettings } from "../themes";
import { skyWeather } from "./live";

const PORTO = { name: "Porto", area: "Portugal", latitude: 41.15, longitude: -8.61 };
let asked: { fetch: boolean }[] = [];
let weather: ((fetch: boolean) => Partial<Weather>) | null = null;
let inSight = true;

beforeEach(() => {
  asked = [];
  weather = null;
  inSight = true;
  forgetReports();
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  class Watcher {
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", Watcher);
  vi.stubGlobal("IntersectionObserver", Watcher);
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  window.matchMedia = (query: string) =>
    ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as never;
  mockIPC((command, args) => {
    if (command === "newtab_places") return [PORTO];
    if (command.endsWith("_list")) return [];
    if (command === "frame_seen") return inSight;
    if (command !== "newtab_weather") return null;
    const { fetch } = args as { fetch: boolean };
    asked.push({ fetch });
    if (!weather) return null;
    return {
      ...{ temperature: 5, feelsLike: 3, humidity: 80, wind: 10, code: 0, isDay: true },
      ...{ days: [], fetchedAt: Date.now(), problem: null, ...weather(fetch) },
    };
  });
  setWorkspace(null);
  setWorkspaces([]);
});
afterEach(() => {
  cleanup();
  clearMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setSettings(null);
});

function open(at: string, changes: Partial<Settings> = {}) {
  vi.setSystemTime(new Date(at));
  setSettings({ ...structuredClone(SETTINGS), theme: "light", ...changes });
  const actions = { openWorkspace: vi.fn(), newTab: vi.fn() };
  render(() => (
    <>
      <Greeting actions={actions as never} onSettings={() => {}} />
      <ToastHost />
    </>
  ));
}
const start = () => screen.getByRole("main");
const sky = () => document.querySelector<HTMLElement>(".sky");
const placed = (place = PORTO) => ({ sky: { ...SETTINGS.sky, place } });

describe("the hour", () => {
  it("puts light words and dark things on at night, and takes them off by day", () => {
    open("2026-06-10T23:30");
    expect(start().dataset.sky).toBe("dark");
    // The dark theme's page, leaning to the night above it.
    expect(start().style.getPropertyValue("--page")).toBe("#1a1c24");
    cleanup();
    open("2026-06-10T12:00");
    expect(start().dataset.sky).toBe("light");
    expect(start().style.getPropertyValue("--surface")).toBe("");
  });

  it("goes on by itself while Nagi is open", async () => {
    open("2026-06-10T19:00");
    expect(start().dataset.sky).toBe("light");
    vi.advanceTimersByTime(4 * 3_600_000);
    await waitFor(() => expect(start().dataset.sky).toBe("dark"));
  });

  it("stays day for those who chose it, and away for those who chose plain", () => {
    open("2026-06-10T23:30", { greeting: "day" });
    expect(start().dataset.sky).toBe("light");
    cleanup();
    open("2026-06-10T23:30", { greeting: "plain" });
    expect(sky()).toBeNull();
    expect(start().dataset.sky).toBeUndefined();
  });
});

describe("the weather", () => {
  it("is what is kept at first and then what is asked for, at the chosen place", async () => {
    weather = () => ({ code: 73 });
    open("2026-06-10T12:00", placed());
    await waitFor(() => expect(sky()?.dataset.kind).toBe("snow"));
    expect(asked[0]).toEqual({ fetch: false });
    await vi.waitFor(() => expect(asked).toContainEqual({ fetch: true }));
  });

  it("is not asked for without a place, or by those who only follow the time", async () => {
    open("2026-06-10T12:00");
    cleanup();
    open("2026-06-10T12:00", { ...placed(), greeting: "time" });
    await new Promise((done) => setTimeout(done, 600));
    expect(asked).toEqual([]);
    expect(sky()?.dataset.kind).toBe("clear");
  });

  it("clears up without a word when the last known one is old", async () => {
    const old = Date.parse("2026-06-10T08:00");
    weather = () => ({ code: 65, fetchedAt: old, problem: "Couldn't reach Open-Meteo." });
    open("2026-06-10T10:30", placed());
    await waitFor(() => expect(sky()?.dataset.kind).toBe("heavy"));
    vi.advanceTimersByTime(40 * 60_000);
    await waitFor(() => expect(sky()?.dataset.kind).toBe("clear"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/Open-Meteo/)).toBeNull();
  });

  it("uses the weather widget's place before the one in Settings", () => {
    const now = structuredClone(normalizeSettings({ sky: { place: PORTO } }));
    expect(skyWeather(now).place?.name).toBe("Porto");
    const there = { name: "Oslo", latitude: 59.9, longitude: 10.7 };
    now.newTab.current.widgets = [
      { id: "w", kind: "weather", x: 0, y: 0, w: 3, h: 3, fill: 0, options: { place: there } },
    ];
    expect(skyWeather(now).place?.name).toBe("Oslo");
  });
});

describe("what moves", () => {
  it("rests while the window is covered, and goes on when it is seen again", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private changed: () => void) {}
        observe() {
          this.changed();
        }
        disconnect() {}
      },
    );
    const wide = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
    const high = vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(400);
    weather = () => ({ code: 3 });
    open("2026-06-10T12:00", placed());
    await waitFor(() => expect(sky()?.dataset.kind).toBe("overcast"));
    const deck = () => document.querySelector<HTMLElement>(".sky-deck")?.style.translate;
    /** Whether the clouds are somewhere else a little later. */
    const moved = async () => {
      const before = deck();
      await new Promise((done) => setTimeout(done, 700));
      return deck() !== before;
    };
    expect(await moved()).toBe(true);
    inSight = false;
    vi.advanceTimersByTime(1100);
    await new Promise((done) => setTimeout(done, 50));
    expect(await moved()).toBe(false);
    inSight = true;
    window.dispatchEvent(new Event("focus"));
    expect(await moved()).toBe(true);
    wide.mockRestore();
    high.mockRestore();
  });
});

describe("the settings", () => {
  it("keeps what people chose before there was weather", () => {
    expect(normalizeSettings({ greeting: "plain" }).greeting).toBe("plain");
    expect(normalizeSettings({ greeting: "sky" }).greeting).toBe("sky");
    expect(normalizeSettings({ greeting: "green" }).greeting).toBe("sky");
    expect(normalizeSettings({ sky: { place: { name: 3 }, offered: "soon" } }).sky).toEqual(
      SETTINGS.sky,
    );
  });

  it("finds a place by name, and forgets it again", async () => {
    setSettings(structuredClone(SETTINGS));
    render(() => <StartScreen />);
    fireEvent.click(screen.getByRole("button", { name: "Choose a place" }));
    fireEvent.input(screen.getByRole("textbox"), { target: { value: "Porto" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Porto/ }));
    await waitFor(() => expect(settings()?.sky.place).toEqual(PORTO));
    expect(await screen.findByText(/^Porto, Portugal/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Forget it" }));
    await waitFor(() => expect(settings()?.sky.place).toBeNull());
  });
});

describe("Christmas", () => {
  const line = () => screen.queryByText("Nagi has a Christmas theme until 6 January.");
  const later = (day: string, before: Settings | null) => {
    cleanup();
    open(day, structuredClone(before) ?? {});
  };

  it("is mentioned once a day, on three days, until someone says no", async () => {
    open("2026-12-23T10:00");
    expect(line()).toBeNull();
    later("2026-12-24T10:00", settings());
    expect(line()).toBeTruthy();
    await waitFor(() => expect(settings()?.sky.offered).toBe("2026-12-24"));
    expect(line()).toBeTruthy();
    later("2026-12-24T18:00", settings());
    expect(line()).toBeNull();
    later("2026-12-25T10:00", settings());
    fireEvent.click(screen.getByRole("button", { name: "No thanks" }));
    await waitFor(() => expect(line()).toBeNull());
    later("2026-12-26T10:00", settings());
    expect(line()).toBeNull();
  });

  it("is worn when tried, snows, and goes back with Undo", async () => {
    open("2026-12-24T12:00");
    fireEvent.click(screen.getByRole("button", { name: "Try it" }));
    await waitFor(() => expect(settings()?.look.lightTheme).toBe("christmas-morning"));
    expect(settings()?.look.darkTheme).toBe("christmas-eve");
    await waitFor(() => expect(sky()?.dataset.kind).toBe("snow"));
    expect(document.querySelector(".sky-sprig")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(settings()?.look.lightTheme).toBe("nagi-light"));
    expect(document.querySelector(".sky-sprig")).toBeNull();
  });

  it("is offered in Appearance from 1 December to 6 January, and kept by who wears it", () => {
    const names = (day: string, look = {}) => {
      cleanup();
      vi.setSystemTime(new Date(day));
      setSettings({
        ...structuredClone(SETTINGS),
        theme: "light",
        look: { ...SETTINGS.look, ...look },
      });
      render(() => <ThemeSettings />);
      const holiday = screen.queryByRole("radiogroup", { name: "For the holidays" });
      const light = screen.getByRole("radiogroup", { name: "Light themes" });
      return [holiday?.textContent ?? null, light.textContent?.includes("Christmas")];
    };
    const both = "Christmas MorningChristmas Eve";
    expect(names("2026-11-30T23:00")).toEqual([null, false]);
    expect(names("2026-12-01T01:00")).toEqual([both, false]);
    expect(names("2027-01-06T23:00")).toEqual([both, false]);
    expect(names("2027-01-07T01:00")).toEqual([null, false]);
    expect(names("2027-03-01T12:00", { lightTheme: "christmas-morning" })).toEqual([null, true]);
  });
});
