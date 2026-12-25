import { APP_LIMIT, APP_WIDTH, type SideApp } from "../../lib/prefs/apps";
import { GUTTER, NARROW } from "../shell/panels";
import type { KnownApp } from "./catalogue";

const fresh = (id: string, known: string | null, title: string, url: string): SideApp => ({
  id,
  known,
  title,
  url,
  pinned: true,
  background: false,
  notify: true,
  muted: false,
  width: APP_WIDTH.start,
  icon: null,
});

export const fromCatalogue = (app: KnownApp, id: string): SideApp => ({
  ...fresh(id, app.key, app.title, app.url),
  width: app.width ?? APP_WIDTH.start,
});

/** An app from an address someone typed, or null when it is not a web address. */
export function fromAddress(text: string, id: string): SideApp | null {
  const input = text.trim();
  if (!input || /\s/.test(input)) return null;
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(input)?.[1]?.toLowerCase();
  // "localhost:3000" reads as a scheme but is a host and a port.
  const named = scheme && !/^[^:]+:\d+(?:[/?#]|$)/.test(input);
  if (named && scheme !== "http" && scheme !== "https") return null;
  const local = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])(?=[:/?#]|$)/i.test(input);
  const full = /^https?:\/\//i.test(input) ? input : `${local ? "http" : "https"}://${input}`;
  try {
    const url = new URL(full);
    if (!local && !url.hostname.includes(".")) return null;
    return fresh(id, null, url.hostname.replace(/^www\./, ""), url.href);
  } catch {
    return null;
  }
}

export const canAdd = (items: readonly SideApp[]) => items.length < APP_LIMIT;

/** The list with `id` at position `to`, or null when nothing moves. */
export function moved(items: readonly SideApp[], id: string, to: number): SideApp[] | null {
  const from = items.findIndex((app) => app.id === id);
  const at = Math.max(0, Math.min(items.length - 1, to));
  if (from < 0 || at === from) return null;
  const next = [...items];
  next.splice(at, 0, ...next.splice(from, 1));
  return next;
}

/**
 * Whether a page's title says something is waiting: "(3) Discord", "• Slack", or Gmail's
 * "Inbox (3) - someone - Gmail". A bracketed number elsewhere is usually part of a headline.
 */
export function saysUnread(title: string, known: string | null): boolean {
  if (/^\s*(?:\(\d+\+?\)|•)/.test(title)) return true;
  return known === "gmail" && /^[^-]*\(\d[\d,.]*\+?\)\s+-\s/.test(title);
}

/** The rail's width, as apps.css draws it. */
export const RAIL = 48;
/** The least a page is given beside a panel. */
const PAGE_ROOM = 520;

/**
 * How wide the panel is in a window of this width, and the widest it can be dragged. A width
 * nobody has chosen leaves the window beside it in its full arrangement where both fit. A
 * chosen one may take more, and in a window too small for both the panel stands alone.
 */
export function panelFit(window: number, wanted: number = APP_WIDTH.start) {
  /** Beside the rail lie the panel, the gap it is dragged by, the page and the margin. */
  const room = window - RAIL - GUTTER * 2 - PAGE_ROOM;
  const most = Math.max(APP_WIDTH.min, Math.min(APP_WIDTH.max, room));
  const easy = window - RAIL - GUTTER * 2 - NARROW;
  const chosen = wanted !== APP_WIDTH.start || easy < APP_WIDTH.min;
  const width = Math.min(most, wanted, chosen ? most : easy);
  return { width, most, alone: room < APP_WIDTH.min };
}

/** The letter drawn for an app with no mark and no icon of its own. */
export const letter = (title: string) => (title.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();
