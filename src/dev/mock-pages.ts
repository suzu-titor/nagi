/**
 * MOCK WEB PAGES. Made-up text for the mock's tabs, so that reading a page,
 * comparing tabs and going back to a passage can be tried without the native app.
 * Development only.
 *
 * Address options: ?selected=1 has some text selected on every page, and
 * ?page=pdf|check|video|changed|long|frames|loading|empty gives the page on screen a
 * problem. ?pages=always adds pages to every question, and ?pages=never turns that site off.
 */
import { emit } from "@tauri-apps/api/event";
import { createSignal } from "solid-js";
import type { ContextAttachment, PageBlock, PageCapture, Tab, TabRuntime } from "../lib/contracts";
import { AI, type Ai } from "../lib/prefs/ai";
import { mockPageTools } from "./mock-page-tools";
import { type Handlers, id, start } from "./mock-tools";

type Line = [PageBlock["kind"], string];

const PREDICTIONS = "https://ocean.example.org/tides/predictions";
const PAGES: Record<string, Line[]> = {
  [PREDICTIONS]: [
    ["heading", "How tide predictions work"],
    [
      "paragraph",
      "The sea at any harbour rises and falls as a sum of simple waves. Each wave keeps its own pace, set by the moon, the sun and the turning of the earth, and each harbour gives those waves its own heights and delays.",
    ],
    [
      "paragraph",
      "To predict a tide, measure a harbour for long enough to separate the waves, then add them up again for the day you care about. Two dozen waves are enough for most ports.",
    ],
    ["heading", "What the tables leave out"],
    [
      "paragraph",
      "Weather. A deep low can lift the water by half a metre, and a steady offshore wind can hold it down. Tables give the astronomical tide and nothing else.",
    ],
  ],
  "https://ocean.example.org/tides/harmonics": [
    ["heading", "Harmonic constituents"],
    [
      "paragraph",
      "The sea at any harbour rises and falls as a sum of simple waves. Each harbour gives those waves its own heights and delays.",
    ],
    ["paragraph", "Two dozen waves are enough for most ports. River ports may need sixty."],
    [
      "paragraph",
      "The largest is the principal lunar wave, which comes round every 12 hours and 25 minutes.",
    ],
  ],
  "https://data.example.net/stations/format": [
    ["heading", "Station data format"],
    [
      "paragraph",
      "Every station file starts with an epoch in UTC. Heights are in metres above chart datum.",
    ],
    ["paragraph", "A gap is an empty line. Do not fill it with zeros."],
  ],
};
const plain = (title: string): Line[] => [
  ["heading", title],
  ["paragraph", "Draw the line first and the labels last, so the labels stay readable."],
];
export const pageText = (url: string, title: string): Line[] => PAGES[url] ?? plain(title);

/** The passage that was last asked for, which its page marks. */
export const [marked, setMarked] = createSignal<{ tabId: string; text: string } | null>(null);
/** Which pages go along by themselves. */
export const mockAi: Ai = {
  ...AI,
  pages: start.get("pages") === "always" ? "always" : "ask",
  sites: start.get("pages") === "never" ? { "ocean.example.org": "never" } : {},
};
export const selecting = start.get("selected") === "1";
const problem = start.get("page");

export function capture(scope: PageCapture["scope"], tab: Tab): PageCapture {
  const text = pageText(tab.url, tab.title);
  const long = Array.from({ length: 60 }, (_, i): Line[] => [
    ["heading", `Part ${i + 1}`],
    ["paragraph", "The tide does not wait, and neither does this page. ".repeat(38)],
  ]).flat();
  const all = problem === "long" ? long : problem === "frames" ? text.slice(0, 1) : text;
  const blocks = (scope === "page" ? all : text.slice(2, 3)).map(([kind, said], i) => ({
    id: `p${i + 1}`,
    kind,
    level: kind === "heading" ? 2 : null,
    text: said,
  }));
  return {
    id: id("capture"),
    tabId: tab.id,
    scope,
    source: { url: tab.url, title: tab.title, capturedAt: Date.now() },
    blocks,
    characters: blocks.reduce((n, b) => n + b.text.length, 0),
    omitted: {
      truncated: scope === "page" && problem === "long",
      frames: scope === "page" && problem === "frames" ? 2 : 0,
      fields: 0,
      ...(scope === "page" && problem === "video" ? { transcript: "closed" as const } : {}),
    },
  };
}

export const asContext = (c: PageCapture, label: string): ContextAttachment => ({
  kind: c.scope,
  id: c.id,
  title: c.source.title,
  label,
  source: c.source,
  tabId: c.tabId,
  blocks: c.blocks,
  omitted: c.omitted,
});

const fail = (code: string, message: string): never => {
  throw { code, message };
};

/** `onScreen` is the tab that ?page= is about. The last tab of a project starts out asleep. */
export function pageHandlers(tabs: () => Tab[], onScreen: string) {
  const live = new Map<string, TabRuntime>();
  const onDisplay = new Set<string>();
  const wake = (tab: Tab) => {
    const broken = tab.id === onScreen;
    const page: TabRuntime = {
      id: tab.id,
      url: broken && problem === "pdf" ? `${tab.url}.pdf` : tab.url,
      title: tab.title,
      favicon: null,
      loading: broken && problem === "loading",
      canGoBack: false,
      canGoForward: false,
      live: true,
      audible: false,
      zoom: 1,
      pdf: false,
      error: null,
    };
    live.set(tab.id, page);
    void emit("browser:tab", page);
  };
  const handlers: Handlers = {
    browser_show: ({ id: tabId }) => {
      const tab = tabs().find((t) => t.id === tabId);
      onDisplay.add(tabId);
      if (tab && !live.has(tabId)) wake(tab);
      return null;
    },
    browser_hide: ({ id: tabId }) => {
      onDisplay.delete(tabId);
      return null;
    },
    browser_read: ({ id: tabId, scope }) => {
      const tab = tabs().find((t) => t.id === tabId);
      if (!tab || !live.has(tabId)) return fail("unavailable", "Open this tab first.");
      if (tabId === onScreen) {
        if (problem === "changed") return fail("page_changed", "The page changed.");
        if (problem === "pdf") return fail("pdf_scanned", "This PDF has no text.");
        if (problem === "check") return fail("person_check", "This page wants a person.");
        if (problem === "empty" || problem === "loading") {
          return fail("unreadable", "This page has no text.");
        }
      }
      return scope === "selection" && !selecting ? null : capture(scope, tab);
    },
    browser_reveal: ({ workspaceId, url, text }) => {
      const open = tabs().filter(
        (t) => t.workspaceId === workspaceId && live.has(t.id) && t.url === url,
      );
      const tab = open.find((t) => onDisplay.has(t.id)) ?? open[0];
      if (!tab) return { status: "not_open", tabId: null };
      if (!onDisplay.has(tab.id)) return { status: "hidden", tabId: tab.id };
      if (tab.id === onScreen && problem === "changed") return { status: "changed", tabId: tab.id };
      const shown = pageText(tab.url, tab.title).some(([, said]) => said.includes(text));
      if (shown) setMarked({ tabId: tab.id, text });
      return { status: shown ? "shown" : "changed", tabId: tab.id };
    },
  };
  /** Runs when a project opens: all but its last tab are loaded. */
  const load = (workspaceId: string) => {
    const mine = tabs().filter((t) => t.workspaceId === workspaceId && t.url !== "nagi:newtab");
    const awake = mine.length > 1 ? mine.slice(0, -1) : mine;
    setTimeout(() => awake.forEach(wake), 50);
  };
  return { handlers: { ...handlers, ...mockPageTools(tabs, live) }, load };
}
