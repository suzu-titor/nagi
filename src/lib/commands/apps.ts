/**
 * The application rail: websites with a page of their own. Command name -> [arguments, result],
 * as in `../contracts.ts`, which includes these.
 */
import type { Bounds } from "../contracts";

/** What the core needs to know about an app. Sent whenever the list changes. */
export interface AppEntry {
  id: string;
  title: string;
  url: string;
  background: boolean;
  notify: boolean;
  muted: boolean;
}

/** An app's page, as it is now. */
export interface AppState {
  id: string;
  /** Empty until it has a page. */
  url: string;
  title: string;
  /** A PNG data address. */
  favicon: string | null;
  /** It has a page in memory, asleep or not. */
  live: boolean;
  asleep: boolean;
  loading: boolean;
  /** It has had something to show. Before that the core keeps it out of sight. */
  ready: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  audible: boolean;
  /** In a window of its own. */
  popped: boolean;
  error: { code: string; message: string } | null;
}

export interface AppCommands {
  /** Takes the current list: closes what was removed and starts what runs in the background. */
  apps_sync: [{ apps: AppEntry[] }, AppState[]];
  /** Puts an app's page on screen, creating or waking it first. */
  apps_open: [{ id: string; bounds: Bounds; under?: boolean }, null];
  apps_bounds: [{ id: string; bounds: Bounds }, null];
  apps_hide: [{ id: string }, null];
  /** A still picture of the page, for while something covers it. */
  apps_snapshot: [{ id: string }, string | null];
  apps_reload: [{ id: string }, null];
  apps_back: [{ id: string }, null];
  apps_forward: [{ id: string }, null];
  apps_focus: [{ id: string }, null];
  /** Moves the running page into its own window. Closing that window moves it back. */
  apps_pop_out: [{ id: string }, null];
  apps_pop_in: [{ id: string }, null];
  /** The person chose an app's notification inside Nagi, so the page is told. */
  apps_notification_clicked: [{ id: string }, null];
}

export interface AppEvents {
  "apps:state": AppState;
  /** An app asked to open a link, which belongs in a tab. */
  "apps:link": { id: string; url: string };
  /** A key pressed while an app's page had the keyboard. */
  "apps:shortcut": { id: string; combo: string };
  /** A notification to show inside Nagi, because Nagi is in front. */
  "apps:notification": { id: string; title: string; body: string };
  /** A tab's page took the keyboard, so a panel that is not pinned leaves. */
  "apps:page-focused": null;
}
