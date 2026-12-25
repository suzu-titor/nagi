import { field, fill, oneOf, textOrNull } from "./fill";

/**
 * What may happen with a site's pages. "ask": a question about the page adds it, and
 * it can be taken off before sending. "always": it is added to every question asked
 * beside it. "never": Nagi does not read the site at all.
 */
export const SITE_ACCESS = ["ask", "always", "never"] as const;
export type SiteAccess = (typeof SITE_ACCESS)[number];

export interface Ai {
  /** For sites without a choice of their own. */
  pages: Exclude<SiteAccess, "never">;
  /** By host name, such as "example.com". Covers its subdomains. */
  sites: Record<string, SiteAccess>;
  /** Text selected on the page goes along with a question about it. */
  useSelection: boolean;
  /** Questions and builds start with these. Null is the first one that is ready. */
  askProvider: string | null;
  askModel: string | null;
  buildProvider: string | null;
  buildModel: string | null;
  effort: string | null;
  helpers: boolean;
  /** How many builds, and how many helpers, may work at once. 1 to 4. */
  builds: number;
  helpersAtOnce: number;
  /** "all": commands and changes to files wait for you. "edits": only commands do. */
  approvals: "all" | "edits";
  /** Conversations settle by themselves after this many days without activity. 0 is never. */
  settleAfterDays: number;
}

export const AI: Ai = {
  pages: "ask",
  sites: {},
  useSelection: true,
  askProvider: null,
  askModel: null,
  buildProvider: null,
  buildModel: null,
  effort: null,
  helpers: true,
  builds: 2,
  helpersAtOnce: 2,
  approvals: "edits",
  settleAfterDays: 0,
};

export function normalizeAi(saved: unknown): Ai {
  const ai = fill(AI, saved);
  const sites = field(saved, "sites");
  const name = (key: keyof Ai) => textOrNull(field(saved, key));
  const count = (n: number) => Math.min(4, Math.max(1, Math.round(n)));
  return {
    ...ai,
    pages: oneOf(["ask", "always"], ai.pages, AI.pages),
    sites: Object.fromEntries(
      Object.entries(sites && typeof sites === "object" ? sites : {}).filter(([, v]) =>
        SITE_ACCESS.includes(v),
      ),
    ),
    askProvider: name("askProvider"),
    askModel: name("askModel"),
    buildProvider: name("buildProvider"),
    buildModel: name("buildModel"),
    effort: name("effort"),
    builds: count(ai.builds),
    helpersAtOnce: count(ai.helpersAtOnce),
    approvals: oneOf(["all", "edits"], ai.approvals, AI.approvals),
    settleAfterDays: Math.min(365, Math.max(0, Math.round(ai.settleAfterDays))),
  };
}

/** The choice for an address: its own, that of a parent domain, or the usual one. */
export function accessFor(ai: Ai, url: string): SiteAccess {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return ai.pages;
  }
  for (let at = host; at; at = at.includes(".") ? at.slice(at.indexOf(".") + 1) : "") {
    if (Object.hasOwn(ai.sites, at)) return ai.sites[at] as SiteAccess;
  }
  return ai.pages;
}
