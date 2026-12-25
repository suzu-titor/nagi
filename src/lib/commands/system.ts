/**
 * The window, browsing data, downloads and site permissions. Command name -> [arguments, result],
 * as in `../contracts.ts`, which includes these.
 */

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
  /** Most recently opened workspace, for `startup: "resume"`. */
  lastWorkspaceId: string | null;
  /** Validated http(s) URLs passed on the command line at launch. */
  launchUrls: string[];
}

export interface DefaultBrowserStatus {
  /** Nagi's HKCU capability keys are registered with Windows. */
  registered: boolean;
  /** Nagi is currently Windows' default handler for both http and https. */
  isDefault: boolean;
  httpDefault: boolean;
  httpsDefault: boolean;
}

export interface SystemCommands {
  // --- Window commands (J) go above this line ---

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
}

export interface SystemEvents {
  // --- Window events (J) go above this line ---

  // --- Native browser services (K) ---
  /** A site is asking for a permission. Answer via `permission_respond`; no answer means deny. */
  "site:permission": PermissionRequest;
  /** A pending permission prompt was answered, timed out, or its tab navigated/closed. */
  "site:permission_closed": { requestId: string };
  /** A download started, made progress, paused, resumed, completed, failed, or was cancelled. */
  "download:updated": Download;
  /** Another Nagi invocation (e.g. a link clicked in another app) asked to open this http(s) URL. */
  "app:open-url": { url: string };
}
