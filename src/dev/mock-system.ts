/** Mock backend for native browser services (K). Development only, never shipped. */
import { emit } from "@tauri-apps/api/event";
import type {
  DefaultBrowserStatus,
  Download,
  HistoryEntry,
  SitePermission,
  TrackingLevel,
} from "../lib/commands/system";
import type { Settings } from "../lib/contracts";
import { type Handlers, HOUR, id, missing, now } from "./mock-tools";

const DAY = 24 * HOUR;

export function systemHandlers(
  getSettings: () => Settings,
  firstWorkspaceId: string | null,
): Handlers {
  let history: HistoryEntry[] = [
    {
      id: id("hist"),
      url: "https://ocean.example.org/tides/harmonics",
      title: "Harmonic constituents",
      visitedAt: now - 15 * 60_000,
      visitCount: 6,
    },
    {
      id: id("hist"),
      url: "https://ocean.example.org/tides/predictions",
      title: "How tide predictions work",
      visitedAt: now - 2 * HOUR,
      visitCount: 4,
    },
    {
      id: id("hist"),
      url: "https://data.example.net/stations/format",
      title: "Station data format",
      visitedAt: now - DAY - 3 * HOUR,
      visitCount: 3,
    },
    {
      id: id("hist"),
      url: "https://charts.example.com/canvas/lines",
      title: "Canvas line charts, step by step",
      visitedAt: now - 3 * DAY,
      visitCount: 2,
    },
  ];

  let tracking: TrackingLevel = getSettings().privacy.tracking;

  let permissions: SitePermission[] = [
    { origin: "https://ocean.example.org", kind: "notifications", state: "allow" },
    { origin: "https://charts.example.com", kind: "clipboard", state: "allow" },
    { origin: "https://ads.example.invalid", kind: "popups", state: "deny" },
  ];

  let downloads: Download[] = [
    {
      id: id("dl"),
      url: "https://data.example.net/stations/harbour-2026.csv",
      fileName: "harbour-2026.csv",
      path: "C:\\Users\\example\\Downloads\\harbour-2026.csv",
      mimeType: "text/csv",
      bytesReceived: 48_120,
      totalBytes: 48_120,
      state: "completed",
      canResume: false,
      error: null,
      startedAt: now - 4 * HOUR,
      endedAt: now - 4 * HOUR + 2_000,
      fileExists: true,
    },
    {
      id: id("dl"),
      url: "https://ocean.example.org/manuals/tide-handbook.pdf",
      fileName: "tide-handbook.pdf",
      path: "C:\\Users\\example\\Downloads\\tide-handbook.pdf",
      mimeType: "application/pdf",
      bytesReceived: 1_240_000,
      totalBytes: 3_600_000,
      state: "paused",
      canResume: true,
      error: null,
      startedAt: now - 25 * 60_000,
      endedAt: null,
      fileExists: false,
    },
  ];

  let defaultBrowser: DefaultBrowserStatus = {
    registered: false,
    isDefault: false,
    httpDefault: false,
    httpsDefault: false,
  };

  const hardwareAccelerationAtStart = getSettings().performance.hardwareAcceleration;
  const smartScreenAtStart = getSettings().privacy.smartScreen;

  const spanCutoff = (span: "hour" | "day" | "week" | "month" | "all"): number | null => {
    const current = Date.now();
    switch (span) {
      case "hour":
        return current - HOUR;
      case "day":
        return current - DAY;
      case "week":
        return current - 7 * DAY;
      case "month":
        return current - 30 * DAY;
      case "all":
        return null;
    }
  };

  const emitDownload = (dl: Download) => {
    void emit("download:updated", dl);
  };

  return {
    app_startup: () => {
      const s = getSettings();
      return {
        startup: s.general.startup,
        restoreTabs: s.general.restoreTabs,
        hardwareAccelerationActive: hardwareAccelerationAtStart,
        smartScreenActive: smartScreenAtStart,
        lastWorkspaceId: firstWorkspaceId,
        launchUrls: [],
        recovered: false,
      };
    },

    history_list: ({ query, since, until, limit = 100, offset = 0 }) => {
      const q = (query ?? "").trim().toLowerCase();
      const filtered = history
        .filter((h) => since === undefined || h.visitedAt >= since)
        .filter((h) => until === undefined || h.visitedAt <= until)
        .filter((h) => !q || h.url.toLowerCase().includes(q) || h.title.toLowerCase().includes(q))
        .sort((a, b) => b.visitedAt - a.visitedAt);
      const entries = filtered.slice(offset, offset + limit);
      return {
        entries,
        total: filtered.length,
        hasMore: offset + entries.length < filtered.length,
      };
    },

    history_suggest: ({ query, limit = 8 }) => {
      const q = query.trim().toLowerCase();
      return history
        .filter((h) => !q || h.url.toLowerCase().includes(q) || h.title.toLowerCase().includes(q))
        .sort((a, b) => b.visitCount - a.visitCount || b.visitedAt - a.visitedAt)
        .slice(0, limit);
    },

    history_delete: ({ id: target }) => {
      history = history.filter((h) => h.id !== target);
      return null;
    },

    history_delete_range: ({ since, until }) => {
      const before = history.length;
      history = history.filter(
        (h) => !(h.visitedAt >= since && (until === undefined || h.visitedAt <= until)),
      );
      return before - history.length;
    },

    browsing_data_clear: ({ kinds, span }) => {
      const cutoff = spanCutoff(span);
      if (kinds.includes("history")) {
        history = cutoff === null ? [] : history.filter((h) => h.visitedAt < cutoff);
      }
      if (kinds.includes("downloads")) {
        downloads = downloads.filter(
          (d) =>
            d.state === "in_progress" ||
            d.state === "paused" ||
            (cutoff !== null && d.startedAt < cutoff),
        );
      }
      return null;
    },

    shield_status: () => ({
      on: true,
      ready: true,
      lists: [
        {
          id: "nagi-basic",
          title: "Nagi basic protection",
          source: "Ships with Nagi",
          licence: "MIT",
          fetchedAt: null,
          bytes: 1200,
          shipped: true,
        },
      ],
      custom: "",
      sitesOff: [],
    }),
    shield_page: ({ tabId }) => ({
      tabId,
      url: "",
      blocked: 12,
      on: true,
      siteOn: true,
    }),
    shield_report: () => {
      const first = new URLSearchParams(location.search).has("firstDay");
      const page = [
        { name: "doubleclick.net", stopped: 7 },
        { name: "facebook.net", stopped: 3 },
        { name: "", stopped: 2 },
      ];
      const counts = [
        0, 0, 12, 31, 44, 28, 9, 17, 52, 71, 66, 40, 22, 18, 35, 58, 94, 128, 87, 41, 26, 33, 49,
        62, 55, 38, 21, 46, 73, 57,
      ];
      const days = counts.map((n, i) => ({
        day: new Date(Date.now() - (29 - i) * 86_400_000).toLocaleDateString("sv"),
        stopped: first && i < 29 ? 0 : n,
      }));
      return {
        page,
        pageStopped: 12,
        days,
        stopped: days.reduce((sum, d) => sum + d.stopped, 0),
        trackers: 41,
        most: [
          { name: "doubleclick.net", stopped: 318 },
          { name: "googlesyndication.com", stopped: 204 },
          { name: "", stopped: 151 },
          { name: "scorecardresearch.com", stopped: 96 },
          { name: "criteo.com", stopped: 88 },
          { name: "facebook.net", stopped: 61 },
          { name: "taboola.com", stopped: 47 },
          { name: "amazon-adsystem.com", stopped: 40 },
          { name: "hotjar.com", stopped: 22 },
        ],
      };
    },
    shield_set_on: ({ on }) => ({
      on,
      ready: true,
      lists: [],
      custom: "",
      sitesOff: [],
    }),
    shield_set_site: () => ({
      on: true,
      ready: true,
      lists: [],
      custom: "",
      sitesOff: [],
    }),
    shield_set_custom: ({ text }) => ({
      on: true,
      ready: true,
      lists: [],
      custom: text,
      sitesOff: [],
    }),
    shield_update: () => ({
      on: true,
      ready: true,
      lists: [],
      custom: "",
      sitesOff: [],
    }),

    privacy_tracking_get: () => tracking,
    privacy_tracking_set: ({ level }) => {
      tracking = level;
      return tracking;
    },

    permissions_list: () => [...permissions],
    permissions_set: ({ origin, kind, state }) => {
      const normalized = new URL(origin).origin;
      permissions = permissions.filter((p) => !(p.origin === normalized && p.kind === kind));
      if (state !== "default") {
        permissions.push({ origin: normalized, kind, state });
      }
      return null;
    },
    permission_respond: ({ requestId }) => {
      void emit("site:permission_closed", { requestId });
      return null;
    },

    downloads_list: () => [...downloads],
    downloads_default_dir: () => "C:\\Users\\example\\Downloads",
    download_pause: ({ id: target }) => {
      const dl = downloads.find((d) => d.id === target) ?? missing();
      dl.state = "paused";
      dl.canResume = true;
      emitDownload(dl);
      return null;
    },
    download_resume: ({ id: target }) => {
      const dl = downloads.find((d) => d.id === target) ?? missing();
      dl.state = "in_progress";
      emitDownload(dl);
      return null;
    },
    download_cancel: ({ id: target }) => {
      const dl = downloads.find((d) => d.id === target) ?? missing();
      dl.state = "cancelled";
      dl.canResume = false;
      dl.endedAt = Date.now();
      emitDownload(dl);
      return null;
    },
    download_open: ({ id: target }) => {
      const dl = downloads.find((d) => d.id === target) ?? missing();
      if (dl.state !== "completed") {
        throw { code: "invalid", message: "Wait for this download to finish before opening it." };
      }
      return null;
    },
    download_show: ({ id: target }) => {
      if (!downloads.some((d) => d.id === target)) missing();
      return null;
    },
    download_remove: ({ id: target }) => {
      const dl = downloads.find((d) => d.id === target) ?? missing();
      if (dl.state === "in_progress" || dl.state === "paused") {
        throw {
          code: "invalid",
          message: "Cancel this download before removing it from the list.",
        };
      }
      downloads = downloads.filter((d) => d.id !== target);
      return null;
    },

    default_browser_status: () => ({ ...defaultBrowser }),
    default_browser_register: () => {
      defaultBrowser = { ...defaultBrowser, registered: true };
      return { ...defaultBrowser };
    },
    default_browser_unregister: () => {
      defaultBrowser = { ...defaultBrowser, registered: false };
      return { ...defaultBrowser };
    },
    default_browser_open_settings: () => null,
  };
}
