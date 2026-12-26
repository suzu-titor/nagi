import type { Settings } from "./contracts";
import { AI, normalizeAi } from "./prefs/ai";
import { APPS, normalizeApps } from "./prefs/apps";
import { DICTATION, normalizeDictation } from "./prefs/dictation";
import { fill, oneOf, within } from "./prefs/fill";
import { FRAME, normalizeFrame } from "./prefs/frame";
import { LOOK, normalizeLook } from "./prefs/look";
import { NEW_TAB, normalizeNewTab } from "./prefs/newtab";
import { normalizePages, PAGES } from "./prefs/pages";
import { normalizeSearch, SEARCH } from "./prefs/search";
import { greetingSky, normalizeSky, SKY } from "./prefs/sky";
import {
  GENERAL,
  normalizeGeneral,
  normalizePrivacy,
  normalizeWriting,
  PERFORMANCE,
  PRIVACY,
  WRITING,
} from "./prefs/use";
import { normalizeThemes } from "./theme";

export const SETTINGS: Settings = {
  theme: "system",
  greeting: "sky",
  sky: SKY,
  reduceTransparency: false,
  showClock: true,
  searchUrl: "https://duckduckgo.com/?q=%s",
  shortcuts: [],
  pinnedSites: [],
  suspendAfterMinutes: 30,
  general: GENERAL,
  search: SEARCH,
  look: LOOK,
  frame: FRAME,
  pages: PAGES,
  newTab: NEW_TAB,
  apps: APPS,
  ai: AI,
  privacy: PRIVACY,
  performance: PERFORMANCE,
  writing: WRITING,
  dictation: DICTATION,
  keys: {},
  customThemes: [],
  welcomed: true,
};

/** Completes settings saved by any earlier version, and repairs what is out of range. */
export function normalizeSettings(saved: unknown): Settings {
  const from = (typeof saved === "object" && saved !== null ? saved : {}) as Partial<Settings>;
  const plain = fill(SETTINGS, from);
  const newTab = normalizeNewTab(from.newTab);
  // Before there were widgets, one switch hid the clock.
  if (!from.newTab && from.showClock === false) {
    newTab.current = {
      ...newTab.current,
      widgets: newTab.current.widgets.filter((w) => w.kind !== "clock"),
    };
  }
  return {
    ...plain,
    theme: oneOf(["system", "light", "dark"], plain.theme, SETTINGS.theme),
    greeting: greetingSky(plain.greeting),
    sky: normalizeSky(from.sky),
    suspendAfterMinutes: within(0, 525_600, plain.suspendAfterMinutes),
    general: normalizeGeneral(from.general),
    search: normalizeSearch(from.search),
    look: normalizeLook(from.look),
    frame: normalizeFrame(from.frame, from.apps),
    pages: normalizePages(from.pages),
    newTab,
    apps: normalizeApps(from.apps),
    customThemes: normalizeThemes(from.customThemes),
    ai: normalizeAi(from.ai),
    privacy: normalizePrivacy(from.privacy),
    writing: normalizeWriting(from.writing),
    dictation: normalizeDictation(from.dictation),
    keys: Object.fromEntries(
      Object.entries(from.keys ?? {}).filter(([, v]) => v === null || typeof v === "string"),
    ),
  };
}
