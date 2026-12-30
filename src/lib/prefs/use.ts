import { field, fill, oneOf, textOrNull, within } from "./fill";

/** Starting, files and tabs that sleep. */
export interface General {
  /** What a launch shows: the greeting, or the last project just as it was. */
  startup: "greeting" | "resume";
  /** Open tabs come back with their project. Off, a project opens with one empty tab. */
  restoreTabs: boolean;
  /** Null is the Windows Downloads folder. */
  downloads: string | null;
  askWhereToSave: boolean;
  /** Asks GitHub once a day whether there is a new version. */
  updates: boolean;
  /** True once the one-line Ask hint on a real page was seen or dismissed. */
  askHintSeen: boolean;
}
export const GENERAL: General = {
  startup: "greeting",
  restoreTabs: true,
  downloads: null,
  askWhereToSave: false,
  updates: true,
  askHintSeen: false,
};
export function normalizeGeneral(saved: unknown): General {
  const general = fill(GENERAL, saved);
  return {
    ...general,
    startup: oneOf(["greeting", "resume"], general.startup, GENERAL.startup),
    downloads: textOrNull(field(saved, "downloads")),
  };
}

export interface Privacy {
  history: boolean;
  /** Days that history is kept. 0 keeps it until it is cleared. */
  historyDays: number;
  /** WebView2's tracking prevention, which also decides about cookies of other sites. */
  tracking: "off" | "basic" | "balanced" | "strict";
  clearOnClose: boolean;
  /** Mist, the built-in blocking of ads and trackers. */
  shield: boolean;
  /** Checks addresses and downloads with Microsoft SmartScreen. Takes effect after a restart. */
  smartScreen: boolean;
  /** Who keeps passwords. With "none", Nagi never offers to save one. */
  passwords: Keeper;
}
export type Keeper = "none" | "nagi" | "bitwarden" | "onepassword" | "protonpass";
export const PRIVACY: Privacy = {
  history: true,
  historyDays: 90,
  tracking: "balanced",
  clearOnClose: false,
  shield: true,
  smartScreen: false,
  passwords: "none",
};
export function normalizePrivacy(saved: unknown): Privacy {
  const privacy = fill(PRIVACY, saved);
  return {
    ...privacy,
    historyDays: Math.round(within(0, 3650, privacy.historyDays)),
    tracking: oneOf(["off", "basic", "balanced", "strict"], privacy.tracking, PRIVACY.tracking),
    smartScreen: field(saved, "smartScreen") === true,
    passwords: oneOf(
      ["none", "nagi", "bitwarden", "onepassword", "protonpass"],
      privacy.passwords,
      PRIVACY.passwords,
    ),
  };
}

export interface Performance {
  /** Hidden tabs are asked to use less memory before they sleep. */
  saveMemory: boolean;
  /** Takes effect at the next start. */
  hardwareAcceleration: boolean;
}
export const PERFORMANCE: Performance = { saveMemory: true, hardwareAcceleration: true };

export interface Writing {
  /** Where kept passages and "Save to notebook" go, by project. Without one, the open notebook. */
  defaultNotebooks: Record<string, string>;
  citations: "numbers" | "titles";
  font: "sans" | "serif";
  width: "narrow" | "regular" | "wide";
  exportSources: "footnotes" | "list" | "none";
}
export const WRITING: Writing = {
  defaultNotebooks: {},
  citations: "numbers",
  font: "sans",
  width: "regular",
  exportSources: "footnotes",
};
export function normalizeWriting(saved: unknown): Writing {
  const w = fill(WRITING, saved);
  const chosen = Object.entries(field(saved, "defaultNotebooks") ?? {});
  return {
    defaultNotebooks: Object.fromEntries(chosen.filter(([, id]) => textOrNull(id))),
    citations: oneOf(["numbers", "titles"], w.citations, WRITING.citations),
    font: oneOf(["sans", "serif"], w.font, WRITING.font),
    width: oneOf(["narrow", "regular", "wide"], w.width, WRITING.width),
    exportSources: oneOf(["footnotes", "list", "none"], w.exportSources, WRITING.exportSources),
  };
}
