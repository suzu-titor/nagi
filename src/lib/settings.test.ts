import { describe, expect, it } from "vitest";
import { AI, accessFor, siteOf } from "./prefs/ai";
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
    privacy: { smartScreen: "yes" },
  });
  expect(now.theme).toBe("system");
  expect(now.look).toMatchObject({ corners: 1.4, accent: null, density: "regular" });
  expect(now.apps.items).toEqual([]);
  expect(now.newTab.current.widgets).toMatchObject([{ kind: "clock", x: 6, w: 6, h: 1 }]);
  expect(now.writing).toMatchObject({ font: "sans", width: "wide" });
  expect(now.writing.defaultNotebooks).toEqual({ w1: "b1" });
  expect(now.ai).toMatchObject({ builds: 4, sites: { "a.example": "never" } });
  expect(now.privacy.smartScreen).toBe(false);
  expect(SETTINGS.privacy.smartScreen).toBe(false);
  expect(normalizeSettings({ privacy: { smartScreen: true } }).privacy.smartScreen).toBe(true);
  expect(normalizeSettings(null)).toEqual(SETTINGS);
});

it("lets a choice for a site cover its subdomains", () => {
  const ai = { ...AI, sites: { "bank.example": "never" as const } };
  expect(accessFor(ai, "https://my.bank.example/account")).toBe("never");
  expect(accessFor(ai, "https://notbank.example/")).toBe("ask");
  expect(accessFor(ai, "nonsense")).toBe("ask");
});

it("only takes places and keys for Build that there are", () => {
  const ai = {
    ...AI,
    place: "moon",
    followUp: "steer",
    sendWith: 4,
    favourites: ["claude/opus", 1],
  };
  expect(normalizeSettings({ ai }).ai).toMatchObject({
    ...{ place: "project", followUp: "steer", sendWith: "enter" },
    favourites: ["claude/opus"],
  });
});

describe("adding pages without being asked", () => {
  const always = { ...AI, pages: "always" as const };
  it("leaves banks, mail, messages, health and sign-in pages to be asked for", () => {
    for (const url of [
      "https://mail.google.com/mail/u/0",
      "https://outlook.live.com/mail",
      "https://online.mybank.example/overview",
      "https://www.chase.com/",
      "https://my.clinic.example/results",
      "https://accounts.example.com/signin",
      "https://web.whatsapp.com/",
    ]) {
      expect(accessFor(always, url), url).toBe("ask");
    }
    for (const url of ["https://en.wikipedia.org/wiki/Tide", "https://toko.id/", "https://a.dev"]) {
      expect(accessFor(always, url), url).toBe("always");
    }
  });
  it("does what the person chose for such a site", () => {
    const ai = { ...always, sites: { "mail.example.com": "always" as const } };
    expect(accessFor(ai, "https://mail.example.com/")).toBe("always");
  });
  it("saves a choice under the name people know, and only for websites", () => {
    expect(siteOf("https://www.example.com/a?b")).toBe("example.com");
    expect(siteOf("https://docs.example.com/")).toBe("docs.example.com");
    expect(siteOf("nagi:newtab")).toBeNull();
  });
});
