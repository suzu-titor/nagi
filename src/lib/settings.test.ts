import { expect, it } from "vitest";
import { AI, accessFor } from "./prefs/ai";
import { normalizeSettings, SETTINGS } from "./settings";

/** What Nagi saved before settings had sections. */
const OLD = {
  theme: "dark",
  greeting: "plain",
  reduceTransparency: true,
  showClock: false,
  searchUrl: "https://www.google.com/search?q=%s",
  shortcuts: [{ id: "a", title: "A", url: "https://a.example/" }],
  pinnedSites: [],
  suspendAfterMinutes: 15,
};

it("keeps what an earlier version saved and adds the rest", () => {
  const now = normalizeSettings(OLD);
  expect(now).toMatchObject({ ...OLD, look: SETTINGS.look, ai: SETTINGS.ai });
  expect(now.newTab.current.widgets.map((w) => w.kind)).toEqual(["search", "sites"]);
});

it("gives the same settings back after saving them", () => {
  const once = normalizeSettings({ ...OLD, keys: { split: null, ask: "ctrl+i" } });
  expect(normalizeSettings(JSON.parse(JSON.stringify(once)))).toEqual(once);
  expect(once.keys).toEqual({ split: null, ask: "ctrl+i" });
});

it("repairs values that make no sense", () => {
  const now = normalizeSettings({
    theme: "neon",
    look: { corners: 9, accent: "red; }", density: 4 },
    apps: { items: [{ id: "x", title: "X", url: "javascript:alert(1)" }, null] },
    newTab: {
      current: { widgets: [{ id: "w", kind: "clock", x: 11, w: 6, h: 0 }, { kind: "?" }] },
    },
    writing: { font: "comic", width: "wide", defaultNotebooks: { w1: "b1", w2: 7 } },
    ai: { builds: 90, sites: { "a.example": "never", "b.example": "sometimes" } },
  });
  expect(now.theme).toBe("system");
  expect(now.look).toMatchObject({ corners: 1.4, accent: null, density: "regular" });
  expect(now.apps.items).toEqual([]);
  expect(now.newTab.current.widgets).toMatchObject([{ kind: "clock", x: 6, w: 6, h: 1 }]);
  expect(now.writing).toMatchObject({ font: "sans", width: "wide" });
  expect(now.writing.defaultNotebooks).toEqual({ w1: "b1" });
  expect(now.ai).toMatchObject({ builds: 4, sites: { "a.example": "never" } });
  expect(normalizeSettings(null)).toEqual(SETTINGS);
});

it("lets a choice for a site cover its subdomains", () => {
  const ai = { ...AI, sites: { "bank.example": "never" as const } };
  expect(accessFor(ai, "https://my.bank.example/account")).toBe("never");
  expect(accessFor(ai, "https://notbank.example/")).toBe("ask");
  expect(accessFor(ai, "nonsense")).toBe("ask");
});
