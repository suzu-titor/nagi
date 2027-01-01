export const NEW_TAB = "nagi:newtab";

/** Accepts "example.com" or a full http(s) address. Returns null for anything else. */
export function siteUrl(text: string): string | null {
  const typed = text.trim();
  if (!typed || /\s/.test(typed)) return null;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(typed);
  // "host:3000" looks like a scheme, so only "name://" or "name:x" without a port is one.
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(typed);
  try {
    const url = new URL(hasScheme ? typed : `${local ? "http" : "https"}://${typed}`);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!local && !hasScheme && !url.hostname.includes(".")) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** The part of an address people recognise. */
export function siteName(url: string): string {
  try {
    const { host, protocol } = new URL(url);
    return protocol === "nagi:" ? "" : host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * Which pinned tab stands behind each tile: the one it was opened in, wherever that has gone
 * since, or else the first pinned tab in order on that site now. At most one tab per tile, so no
 * tab is ever lost from sight.
 */
export function tileTabs<T extends { id: string; pinned: boolean; url: string }>(
  sorted: readonly T[],
  sites: readonly { id: string; url: string }[],
  urlOf: (tab: T) => string = (tab) => tab.url,
  tileOf: (tabId: string) => string | undefined = () => undefined,
): Map<string, string> {
  const taken = new Set<string>();
  const map = new Map<string, string>();
  const known = new Set(sites.map((site) => site.id));
  for (const tab of sorted) {
    const site = tab.pinned ? tileOf(tab.id) : undefined;
    if (!site || !known.has(site)) continue;
    taken.add(tab.id);
    if (!map.has(site)) map.set(site, tab.id);
    else taken.delete(tab.id);
  }
  for (const site of sites) {
    const name = siteName(site.url);
    if (!name || map.has(site.id)) continue;
    const match = sorted.find(
      (tab) => tab.pinned && !taken.has(tab.id) && siteName(urlOf(tab)) === name,
    );
    if (match) {
      taken.add(match.id);
      map.set(site.id, match.id);
    }
  }
  return map;
}

export function siteLetter(url: string, title: string): string {
  const from = siteName(url) || title;
  return (/[\p{L}\p{N}]/u.exec(from)?.[0] ?? "·").toUpperCase();
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\]|.*\.localhost)$/;

/** Plain http is only fine on this computer. */
export function isInsecure(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "http:" && !LOOPBACK.test(hostname);
  } catch {
    return false;
  }
}

/** True for a page served over https. */
export function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/** Plain http on this computer, such as a local preview. */
export function isLoopbackHttp(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "http:" && LOOPBACK.test(hostname);
  } catch {
    return false;
  }
}

/** A search address must be https and say where the words go. */
export function searchUrlProblem(url: string): string | null {
  if (!url.includes("%s")) return "Add %s where the search words should go.";
  try {
    if (new URL(url.replace("%s", "test")).protocol === "https:") return null;
  } catch {
    // Reported below.
  }
  return "Use a full address that starts with https://";
}

const DAY = 86_400_000;

/** "today at 14:20", "yesterday at 09:05", "Monday" or "3 May". */
export function when(time: number, now = Date.now()): string {
  const date = new Date(time);
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const clock = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (time >= midnight) return `today at ${clock}`;
  if (time >= midnight - DAY) return `yesterday at ${clock}`;
  if (time >= midnight - 6 * DAY) return date.toLocaleDateString([], { weekday: "long" });
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString([], {
    day: "numeric",
    month: "long",
    year: sameYear ? undefined : "numeric",
  });
}

export function hello(hour: number): string {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 18) return "Good afternoon";
  return "Good evening";
}
