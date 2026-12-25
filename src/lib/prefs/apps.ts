import { fill, oneOf, within } from "./fill";
import { SIDES, type Side } from "./frame";

/** A website kept in the application rail. It has its own page, not a tab. */
export interface SideApp {
  id: string;
  /** Known to Nagi, for its icon, or null for a site the person added. */
  known: string | null;
  title: string;
  /** http or https. */
  url: string;
  pinned: boolean;
  /** Keeps its page running after the panel closes, for sound and messages. */
  background: boolean;
  /** Whether its notifications are shown. */
  notify: boolean;
  /** Width of its panel in CSS pixels. */
  width: number;
}

export interface Apps {
  shown: boolean;
  side: Side;
  /** Slides away until the mouse is at the edge. */
  autoHide: boolean;
  items: SideApp[];
}

export const APPS: Apps = { shown: false, side: "left", autoHide: false, items: [] };

const isApp = (v: unknown): v is SideApp =>
  typeof v === "object" &&
  v !== null &&
  ["id", "title", "url"].every((k) => typeof (v as never)[k] === "string") &&
  /^https?:\/\//i.test((v as SideApp).url);

export function normalizeApps(saved: unknown): Apps {
  const apps = fill(APPS, saved);
  return {
    ...apps,
    side: oneOf(SIDES, apps.side, APPS.side),
    items: apps.items.filter(isApp).map((app) => ({
      id: app.id,
      known: typeof app.known === "string" ? app.known : null,
      title: app.title,
      url: app.url,
      pinned: app.pinned !== false,
      background: app.background === true,
      notify: app.notify !== false,
      width: within(320, 900, Number(app.width) || 420),
    })),
  };
}
