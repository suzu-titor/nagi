/** What the Mist report says and draws, apart from how it looks. */
import type { MistDay } from "../../lib/commands/system";

/** Who runs a well-known tracker, unless its address already says it. */
const OWNERS: Record<string, string> = {
  "2mdn.net": "Google",
  "admob.com": "Google",
  "adservice.google.com": "Google",
  "app-measurement.com": "Google",
  "doubleclick.net": "Google",
  "google-analytics.com": "Google",
  "googleadservices.com": "Google",
  "googlesyndication.com": "Google",
  "googletagmanager.com": "Google",
  "googletagservices.com": "Google",
  "facebook.com": "Meta",
  "facebook.net": "Meta",
  "amazon-adsystem.com": "Amazon",
  "bing.com": "Microsoft",
  "clarity.ms": "Microsoft",
  "adnxs.com": "Microsoft",
  "ads-twitter.com": "X",
  "t.co": "X",
  "licdn.com": "LinkedIn",
  "sc-static.net": "Snap",
  "redditstatic.com": "Reddit",
  "demdex.net": "Adobe",
  "omtrdc.net": "Adobe",
  "everesttech.net": "Adobe",
  "rubiconproject.com": "Magnite",
  "casalemedia.com": "Index Exchange",
  "adsrvr.org": "The Trade Desk",
  "scorecardresearch.com": "Comscore",
  "imrworldwide.com": "Nielsen",
  "quantserve.com": "Quantcast",
  "quantcount.com": "Quantcast",
  "moatads.com": "Oracle",
  "bluekai.com": "Oracle",
  "nr-data.net": "New Relic",
};

export const ownerOf = (tracker: string): string | undefined =>
  Object.hasOwn(OWNERS, tracker) ? OWNERS[tracker] : undefined;

export const many = (n: number) => n.toLocaleString();

/** "1 ad or tracker", "1,284 ads and trackers" */
export const stoppedWords = (n: number) =>
  n === 1 ? "1 ad or tracker" : `${many(n)} ads and trackers`;

/** A day of the report, which has no time and so no zone. */
export function dayWords(day: string, today: string): string {
  if (day === today) return "today";
  const at = new Date(`${day}T12:00:00`);
  return at.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** The days worth drawing: from the first with something in it, and never less than a week. */
export function drawn(days: readonly MistDay[]): readonly MistDay[] {
  const first = days.findIndex((d) => d.stopped > 0);
  return days.slice(Math.min(first < 0 ? days.length : first, Math.max(0, days.length - 7)));
}

/** What the report says first. */
export function headline(days: readonly MistDay[], stopped: number): string {
  if (stopped === 0) return "Nothing stopped yet. This fills in while you browse.";
  const today = days.at(-1)?.stopped === stopped;
  return `${stoppedWords(stopped)} stopped ${today ? "today" : "in 30 days"}`;
}

/** The latest of the busiest days, or nothing when every day is empty. */
export function busiest(days: readonly MistDay[]): number | null {
  let best: number | null = null;
  for (const [i, d] of days.entries())
    if (d.stopped > 0 && d.stopped >= (best === null ? 0 : (days[best]?.stopped ?? 0))) best = i;
  return best;
}

export interface Spot {
  x: number;
  y: number;
}

/** The days from edge to edge, with room left at both `sides`. */
export function spots(days: readonly MistDay[], width: number, height: number, sides = 0): Spot[] {
  const top = Math.max(1, ...days.map((d) => d.stopped));
  const step = days.length > 1 ? (width - 2 * sides) / (days.length - 1) : 0;
  return days.map((d, i) => ({ x: sides + i * step, y: height - (d.stopped / top) * height }));
}

const at = (n: number) => Number(n.toFixed(2));

/**
 * A soft line through every day. It never rises above a day or dips under the ground between
 * two of them, so the shape says nothing that the numbers do not (Fritsch and Carlson).
 */
export function ridge(points: readonly Spot[]): string {
  const first = points[0];
  if (!first) return "";
  const slope = (i: number) => {
    const [a, b] = [points[i], points[i + 1]];
    return a && b ? (b.y - a.y) / (b.x - a.x) : 0;
  };
  const lean = points.map((_, i) => {
    const [before, after] = [slope(i - 1), slope(i)];
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  let path = `M${at(first.x)} ${at(first.y)}`;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1] as Spot, points[i] as Spot];
    const third = (b.x - a.x) / 3;
    path += `C${at(a.x + third)} ${at(a.y + (lean[i - 1] ?? 0) * third)} ${at(b.x - third)} ${at(b.y - (lean[i] ?? 0) * third)} ${at(b.x)} ${at(b.y)}`;
  }
  return path;
}
