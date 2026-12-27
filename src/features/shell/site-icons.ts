/**
 * The icons of the sites the person keeps at hand, so that they show before the site is open.
 * They stay on this computer, and only those of pinned sites and shortcuts are kept.
 */
import { createRoot, createSignal } from "solid-js";
import { runtime, settings } from "../../lib/app-state";
import { on } from "../../lib/ipc";
import { siteName } from "./sites";

const KEY = "nagi.site-icons";
const MOST = 48 * 1024;

function read(): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    const all = saved && typeof saved === "object" ? Object.entries(saved) : [];
    return Object.fromEntries(
      all.filter((e): e is [string, string] => /^data:image\//.test(String(e[1]))),
    );
  } catch {
    return {};
  }
}
const { kept, setKept } = createRoot(() => {
  const [kept, setKept] = createSignal(read());
  return { kept, setKept };
});

const wanted = () => {
  const all = settings();
  return new Set(
    [...(all?.pinnedSites ?? []), ...(all?.shortcuts ?? [])].map((s) => siteName(s.url)),
  );
};

export function keepIcon(url: string, icon: string | null | undefined): void {
  const site = siteName(url);
  if (!icon?.startsWith("data:image/") || icon.length > MOST) return;
  const sites = wanted();
  if (!sites.has(site) || kept()[site] === icon) return;
  // Those of sites that are not kept any more go at the same time.
  const next = Object.fromEntries(Object.entries(kept()).filter(([name]) => sites.has(name)));
  setKept({ ...next, [site]: icon });
  try {
    localStorage.setItem(KEY, JSON.stringify(kept()));
  } catch {
    // Without room for it the icon is there until Nagi closes.
  }
}

/** The icon of a site: from an open tab, or as it was the last time. */
export function iconOf(url: string): string | null {
  const site = siteName(url);
  const open = Object.values(runtime).find((r) => r?.favicon && siteName(r.url) === site);
  return open?.favicon ?? kept()[site] ?? null;
}

export const attachSiteIcons = () =>
  on("browser:tab", (page) => {
    if (page.favicon && !page.loading) keepIcon(page.url, page.favicon);
  });
