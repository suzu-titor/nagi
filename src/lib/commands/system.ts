/**
 * The window, browsing data, downloads and site permissions. Command name -> [arguments, result],
 * as in `../contracts.ts`, which includes these.
 */

import type { Keeper } from "../prefs/use";

// --- The window (J) ---

/** A part of the window's caption that Windows hit tests, over what the interface paints. */
export type CaptionPart = "minimize" | "maximize" | "close";

export interface FrameState {
  maximized: boolean;
  fullscreen: boolean;
  focused: boolean;
}

/** The sheet's corners over a page, as they are styled. */
export interface Sheet {
  /** Radii in CSS pixels, clockwise from the top left. */
  radii: [number, number, number, number];
  /** Pixels of the screen to one of CSS. */
  scale: number;
  /** The power of the curve: 2 is a circle's. */
  exponent: number;
  /** What lies behind the sheet, as #rrggbb. */
  color: string;
}

/** An opening in the pages, in CSS pixels of the window. */
export interface Hole {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  /** Pixels of the screen to one of CSS. */
  scale: number;
  /** The side it slides in from. The page beside it gets a sheet's round corners. */
  flat?: "left" | "right";
}

/** What an opening in the pages is for. Each has one of its own. */
export type HoleFor = "sheet" | "note" | "sidebar" | "apps";

// --- Native browser services types (K) ---

export interface HistoryEntry {
  id: string;
  url: string;
  title: string;
  /** Milliseconds since the Unix epoch of the most recent visit. */
  visitedAt: number;
  visitCount: number;
}

export interface HistoryPage {
  entries: HistoryEntry[];
  total: number;
  hasMore: boolean;
}

export type BrowsingDataKind = "history" | "cookies" | "cache" | "downloads";
export type BrowsingDataSpan = "hour" | "day" | "week" | "month" | "all";
export type TrackingLevel = "off" | "basic" | "balanced" | "strict";

export type PermissionKind =
  | "camera"
  | "microphone"
  | "location"
  | "notifications"
  | "clipboard"
  | "popups"
  | "sensors"
  | "autoDownloads"
  | "fileReadWrite"
  | "autoplay"
  | "localFonts"
  | "midi"
  | "windowManagement";

export type PermissionState = "default" | "allow" | "deny";

export interface SitePermission {
  origin: string;
  kind: PermissionKind;
  state: "allow" | "deny";
}

export interface PermissionRequest {
  requestId: string;
  tabId: string;
  origin: string;
  kind: PermissionKind;
  userInitiated: boolean;
}

export type DownloadState = "in_progress" | "paused" | "completed" | "cancelled" | "failed";

export interface Download {
  id: string;
  url: string;
  fileName: string;
  path: string;
  mimeType: string;
  bytesReceived: number;
  /** Null when the server did not report a file size. */
  totalBytes: number | null;
  state: DownloadState;
  canResume: boolean;
  error: string | null;
  startedAt: number;
  endedAt: number | null;
  fileExists: boolean;
}

export interface StartupInfo {
  startup: "greeting" | "resume";
  restoreTabs: boolean;
  /** Whether hardware acceleration was active when Nagi started. */
  hardwareAccelerationActive: boolean;
  /** Whether Microsoft SmartScreen protection was active when Nagi started. */
  smartScreenActive: boolean;
  /** Most recently opened workspace, for `startup: "resume"`. */
  lastWorkspaceId: string | null;
  /** Validated http(s) URLs passed on the command line at launch. */
  launchUrls: string[];
  /** The interface stopped working and was loaded again while Nagi kept running. */
  recovered: boolean;
}

export interface ShieldList {
  id: string;
  title: string;
  source: string;
  licence: string;
  fetchedAt: number | null;
  bytes: number;
  shipped: boolean;
}

export interface ShieldStatus {
  on: boolean;
  ready: boolean;
  lists: ShieldList[];
  custom: string;
  sitesOff: string[];
}

export interface PageShield {
  tabId: string;
  url: string;
  blocked: number;
  on: boolean;
  siteOn: boolean;
}

export interface Tracker {
  /** Its registered domain. Empty for ads that a site serves from its own address. */
  name: string;
  stopped: number;
}

export interface MistDay {
  /** Such as "2026-12-26", by this computer's clock. */
  day: string;
  stopped: number;
}

/** What Mist stopped. The thirty days are kept without the pages it happened on. */
export interface MistReport {
  page: Tracker[];
  pageStopped: number;
  /** One for each of the last thirty days, oldest first. */
  days: MistDay[];
  stopped: number;
  trackers: number;
  most: Tracker[];
}

export interface DefaultBrowserStatus {
  /** Nagi's HKCU capability keys are registered with Windows. */
  registered: boolean;
  /** Nagi is currently Windows' default handler for both http and https. */
  isDefault: boolean;
  httpDefault: boolean;
  httpsDefault: boolean;
}

/** One profile of another browser on this computer. */
export interface BringSource {
  id: string;
  browser: string;
  /** The profile's name, when that browser has more than one in use. */
  profile: string | null;
  bookmarks: number;
  /** The browser's own icon, as a picture address. */
  icon: string | null;
}

export interface Brought {
  bookmarks: number;
  /** Bookmarks that were in Nagi already. */
  known: number;
  visits: number;
}

/** A project in T3 Code, with the threads that can be brought over. */
export interface Vault {
  name: string;
  path: string;
  /** Some of its pages are in Nagi already. */
  brought: boolean;
}

export interface T3Project {
  id: string;
  name: string;
  folder: string;
  /** Its folder is still there. Without it the threads have no project to go to. */
  here: boolean;
  /** Newest first. */
  threads: {
    id: string;
    title: string;
    updatedAt: number;
    /** How many the person wrote. */
    messages: number;
    /** In Nagi already. */
    brought: boolean;
  }[];
}
export interface T3Brought {
  threads: number;
  /** Of those, the ones that were settled there and so are here. */
  settled: number;
  /** In Nagi already. */
  known: number;
  /** Gone from T3 Code since, or their folder is. */
  missed: number;
  /** So long that only the newest part came. */
  shortened: number;
}

export type PasswordsStatus = { keeper: Keeper } & (
  | { stage: "idle" }
  | { stage: "fetching"; percent: number }
  | { stage: "here"; version: string }
  | { stage: "failed"; why: string }
);

export interface SystemCommands {
  // --- The window (J) ---
  /** The size of one caption button on screen, in physical pixels. */
  frame_buttons: [{ width: number; height: number }, null];
  frame_state: [undefined, FrameState];
  /** Whether any of the window can be seen: not minimized, nor covered by other windows. */
  frame_seen: [undefined, boolean];
  frame_action: [{ action: CaptionPart }, null];
  /** The window's system menu, at a point of the interface in physical pixels. */
  frame_menu: [{ x?: number; y?: number }, null];
  /** Moves the window with the pointer until the button that is down now comes up. */
  frame_drag: [undefined, null];
  frame_fullscreen: [{ on: boolean }, null];
  /** Asks a tab's page to leave its own fullscreen. */
  frame_end_page_fullscreen: [{ id: string }, null];
  /** Says how a page's sheet is rounded, before or while it is on screen. None is square. */
  frame_corners: [{ id: string; sheet: Sheet | null }, null];
  /** An opening in every page on screen, one for each thing that lies there. Null closes it. */
  /** Where the pointer is in the window, in pixels of the screen. */
  frame_pointer: [undefined, [number, number] | null];
  frame_hole: [{ hole: Hole | null; of?: HoleFor }, null];
  /** Slides a page under the interface, where it goes on, or back over it. */
  /** True when the page had the keyboard, which is Nagi's then. */
  frame_under: [{ id: string; under: boolean }, boolean];
  /** Answers once a page that was shown under the interface has drawn itself. */
  frame_painted: [{ id: string }, boolean];

  // --- Native browser services (K) ---
  /** Startup settings, active hardware acceleration state, and any launch URLs. */
  app_startup: [undefined, StartupInfo];

  /** Search or page through main-frame visits, newest first. */
  history_list: [
    { query?: string; since?: number; until?: number; limit?: number; offset?: number },
    HistoryPage,
  ];
  /** Fast frecency-ranked suggestions for the address bar and new tab search. */
  history_suggest: [{ query: string; limit?: number }, HistoryEntry[]];
  history_delete: [{ id: string }, null];
  /** Deletes visits with visitedAt in [since, until] (inclusive). Returns how many were removed. */
  history_delete_range: [{ since: number; until?: number }, number];

  /** Clears selected browsing data from WebView2's pages profile and Nagi's database. */
  browsing_data_clear: [{ kinds: BrowsingDataKind[]; span: BrowsingDataSpan }, null];

  /** Reads the live tracking prevention level from WebView2's pages profile. */
  privacy_tracking_get: [undefined, TrackingLevel];
  /** Sets the tracking prevention level on WebView2's pages profile and returns the readback value. */
  privacy_tracking_set: [{ level: TrackingLevel }, TrackingLevel];

  /** Lists non-default site permissions from WebView2's profile and Nagi's pop-up rules. */
  permissions_list: [undefined, SitePermission[]];
  /** Sets a site permission ("default" resets it to ask). */
  permissions_set: [{ origin: string; kind: PermissionKind; state: PermissionState }, null];
  /** Answers a live "site:permission" request once or remembered for that origin. */
  permission_respond: [{ requestId: string; allow: boolean; remember: boolean }, null];

  downloads_list: [undefined, Download[]];
  /** Resolved Windows Downloads folder used when `general.downloads` is null. */
  downloads_default_dir: [undefined, string];
  download_pause: [{ id: string }, null];
  download_resume: [{ id: string }, null];
  download_cancel: [{ id: string }, null];
  /** Opens a completed download with the Windows shell. Never called automatically. */
  download_open: [{ id: string }, null];
  /** Opens File Explorer with the downloaded file selected. */
  download_show: [{ id: string }, null];
  /** Removes a finished download from the list without deleting the file on disk. */
  download_remove: [{ id: string }, null];

  default_browser_status: [undefined, DefaultBrowserStatus];
  /** Registers Nagi's capabilities under HKCU. Never changes the default silently. */
  default_browser_register: [undefined, DefaultBrowserStatus];
  /** Removes Nagi's HKCU capability registration. */
  default_browser_unregister: [undefined, DefaultBrowserStatus];
  /** Opens Windows' Default apps settings page for Nagi. */
  default_browser_open_settings: [undefined, null];

  shield_status: [undefined, ShieldStatus];
  shield_page: [{ tabId: string }, PageShield];
  shield_report: [{ tabId?: string }, MistReport];
  shield_set_on: [{ on: boolean }, ShieldStatus];
  shield_set_site: [{ origin: string; on: boolean }, ShieldStatus];
  shield_set_custom: [{ text: string }, ShieldStatus];
  shield_update: [undefined, ShieldStatus];

  /** Other browsers here that have bookmarks or history. Only reads. */
  bring_sources: [undefined, BringSource[]];
  bring_take: [{ sources: string[]; what: { bookmarks: boolean; history: boolean } }, Brought];
  /** Asks for a file of bookmarks. Null when none was picked. */
  bring_file: [undefined, Brought | null];
  /** Whether T3 Code was ever used here. */
  bring_t3_here: [undefined, boolean];
  /** Its projects and threads. Only reads. */
  bring_t3_look: [undefined, T3Project[]];
  bring_t3_take: [{ threads: string[] }, T3Brought];
  /** The vaults that Obsidian has open or knows here. Reads its list of them and nothing in them. */
  bring_vaults: [undefined, Vault[]];

  passwords_status: [undefined, PasswordsStatus];
  /** Tries the download of the chosen manager again. */
  passwords_retry: [undefined, PasswordsStatus];
  /**
   * Opens the chosen manager's page in the room its sheet has made, in pixels of the screen from
   * the corner of the window. Answers with the page's name, for its corners.
   */
  passwords_open: [{ place: PagePlace }, string];
  passwords_place: [{ place: PagePlace }, null];
  passwords_close: [undefined, null];
  /** Makes the manager's page ready and hidden, so the sheet can open at once. */
  passwords_prepare: [undefined, null];
  /** Wakes the manager's background when the pointer rests on its button. */
  passwords_wake: [undefined, null];
  /** Deletes every password saved in Nagi's own store. */
  passwords_forget: [undefined, null];
}

export interface PagePlace {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SystemEvents {
  // --- The window (J) ---
  "frame:state": FrameState;
  /** What the pointer is doing with a caption button. */
  "frame:caption": { hover: CaptionPart | null; pressed: CaptionPart | null };
  "frame:page-fullscreen": { tabId: string; on: boolean };

  // --- Native browser services (K) ---
  /** A site is asking for a permission. Answer via `permission_respond`; no answer means deny. */
  "site:permission": PermissionRequest;
  /** A pending permission prompt was answered, timed out, or its tab navigated/closed. */
  "site:permission_closed": { requestId: string };
  /** A download started, made progress, paused, resumed, completed, failed, or was cancelled. */
  "download:updated": Download;
  /** Taken off the list, here or in another window. */
  "downloads:removed": string[];
  /** Another Nagi invocation (e.g. a link clicked in another app) asked to open this http(s) URL. */
  "app:open-url": { url: string };
  "shield:page": PageShield;
  "shield:ready": null;
  "shield:changed": ShieldStatus;
  "passwords:changed": PasswordsStatus;
  /** Escape was pressed in the manager's page, or a link in it has gone to a tab. */
  "passwords:close": null;
}
