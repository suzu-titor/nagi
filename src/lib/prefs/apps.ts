import { fill, oneOf, textOrNull, within } from "./fill";
import { SIDES, type Side } from "./frame";

/** A website kept in the application rail. It has its own page, not a tab. */
export interface SideApp {
  id: string;
  /** Known to Nagi, for its icon, or null for a site the person added. */
  known: string | null;
  title: string;
  /** http or https. */
  url: string;
  /** Its panel stays beside the page until it is closed, instead of leaving when you go back. */
  pinned: boolean;
  /** Keeps its page running after the panel closes, for sound and messages. */
  background: boolean;
  /** Whether its notifications are shown. */
  notify: boolean;
  muted: boolean;
  /** Width of its panel in CSS pixels. */
  width: number;
  /** The site's own icon, for a site the person added. A small PNG data address. */
  icon: string | null;
}

export interface Apps {
  shown: boolean;
  side: Side;
  /** Slides away until the mouse is at the edge. */
  autoHide: boolean;
  items: SideApp[];
}

export const APPS: Apps = { shown: false, side: "left", autoHide: false, items: [] };

export const APP_WIDTH = { min: 320, max: 900, start: 420 } as const;
/** The rail holds this many, so that each keeps a readable target and Ctrl+Alt+digits mean something. */
export const APP_LIMIT = 24;
/** A favicon is checked and capped by the core. This only keeps a damaged file from growing. */
const ICON_LIMIT = 45_000;

const isApp = (v: unknown): v is SideApp =>
  typeof v === "object" &&
  v !== null &&
  ["id", "title", "url"].every((k) => typeof (v as never)[k] === "string") &&
  /^[A-Za-z0-9-]{1,64}$/.test((v as SideApp).id) &&
  /^https?:\/\//i.test((v as SideApp).url);

const icon = (saved: unknown): string | null => {
  const text = textOrNull(saved);
  return text && text.length <= ICON_LIMIT && text.startsWith("data:image/png;base64,")
    ? text
    : null;
};

export function normalizeApps(saved: unknown): Apps {
  const apps = fill(APPS, saved);
  const seen = new Set<string>();
  return {
    ...apps,
    side: oneOf(SIDES, apps.side, APPS.side),
    items: apps.items
      .filter(isApp)
      .filter((app) => !seen.has(app.id) && seen.add(app.id))
      .slice(0, APP_LIMIT)
      .map((app) => ({
        id: app.id,
        known: typeof app.known === "string" ? app.known : null,
        title: app.title.slice(0, 80),
        url: app.url,
        pinned: app.pinned !== false,
        background: app.background === true,
        notify: app.notify !== false,
        muted: app.muted === true,
        width: within(APP_WIDTH.min, APP_WIDTH.max, Number(app.width) || APP_WIDTH.start),
        icon: icon(app.icon),
      })),
  };
}
