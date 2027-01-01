import type { Permission } from "../contracts";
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
  /** A question may have Nagi search the web before it is answered. */
  lookUp: boolean;
  /** Questions and builds start with these. Null is the first one that is ready. */
  askProvider: string | null;
  askModel: string | null;
  buildProvider: string | null;
  buildModel: string | null;
  effort: string | null;
  helpers: boolean;
  /** How many builds may work at once. 1 to 4. */
  builds: number;
  /** And how many helpers. 0 is as many as a build starts. */
  helpersAtOnce: number;
  /** What builds start with. Each can have its own. */
  approvals: Permission;
  /** Where builds work unless a message says otherwise. */
  place: "project" | "worktree" | "copy";
  /** What a message to Build does while another is being worked on. Ctrl+Enter does the other. */
  followUp: "queue" | "steer";
  /** The key that sends a message in Build. With "ctrl", Enter starts a new line. */
  sendWith: "enter" | "ctrl";
  /** Models that come first in Build, such as "claude/opus". */
  favourites: string[];
  /** How much of a build's step log to show in the conversation. */
  activityLog: "all" | "errors" | "none";
  /** Conversations settle by themselves after this many days without activity. 0 is never. */
  settleAfterDays: number;
  /** Says so when a conversation that is not on screen finishes, fails or needs the person. */
  notices: boolean;
  /** Shows what a build asks wherever the person is, to be answered there. */
  requests: boolean;
  /** A short sound when a build needs the person. */
  sound: boolean;
}

export const AI: Ai = {
  pages: "ask",
  sites: {},
  useSelection: true,
  lookUp: true,
  askProvider: null,
  askModel: null,
  buildProvider: null,
  buildModel: null,
  effort: null,
  helpers: true,
  builds: 2,
  helpersAtOnce: 0,
  approvals: "edits",
  place: "project",
  followUp: "queue",
  sendWith: "enter",
  favourites: [],
  activityLog: "all",
  settleAfterDays: 0,
  notices: true,
  requests: true,
  sound: true,
};

/** At once, as in the core. */
export const MOST_BUILDS = 4;
/** What can be chosen besides no limit. */
export const HELPER_LIMITS = [1, 2, 3, 5, 10, 20] as const;
const MOST_HELPERS = 50;

export function normalizeAi(saved: unknown): Ai {
  const ai = fill(AI, saved);
  const sites = field(saved, "sites");
  const name = (key: keyof Ai) => textOrNull(field(saved, key));
  const count = (n: number, most: number) => Math.min(most, Math.max(1, Math.round(n)));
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
    builds: count(ai.builds, MOST_BUILDS),
    helpersAtOnce: Math.min(MOST_HELPERS, Math.max(0, Math.round(ai.helpersAtOnce))),
    approvals: oneOf(["all", "edits", "auto"], ai.approvals, AI.approvals),
    place: oneOf(["project", "worktree", "copy"], ai.place, AI.place),
    followUp: oneOf(["queue", "steer"], ai.followUp, AI.followUp),
    sendWith: oneOf(["enter", "ctrl"], ai.sendWith, AI.sendWith),
    favourites: ai.favourites.filter((f) => typeof f === "string").slice(0, 100),
    activityLog: oneOf(["all", "errors", "none"], ai.activityLog, AI.activityLog),
    settleAfterDays: Math.min(365, Math.max(0, Math.round(ai.settleAfterDays))),
  };
}

/**
 * Words in a host name that mean money, mail, messages, health or signing in. It is a
 * guess, and errs towards asking: it only ever keeps a page from being added on its own.
 */
const PERSONAL_WORD =
  /(^|[.-])(e?-?banking|bank|credit-?union|pay|payments?|billing|wallet|tax(es)?|payroll|pensions?|mortgage|invest(ing|ments?)?|broker(age)?|insurance|(web|e-?|my)?mail|inbox|messages?|messenger|chat|dms?|health|healthcare|medical|medicine|clinic|hospital|patients?|doctors?|dental|pharmacy|therapy|mychart|login|log-?in|sign-?in|auth|sso|identity|id|accounts?|myaccount|passwords?|vault)[.-]/;
const PERSONAL_PART =
  /bank|banco|banque|sparkasse|raiffeisen|creditunion|healthcare|hospital|clinic|pharma(cy|cie)|insurance|\.health$/;
const PERSONAL_SITES = new Set(
  `paypal venmo cash klarna revolut wise monzo starling n26 chase hsbc barclays natwest lloyds
   santander citi citibank wellsfargo capitalone americanexpress amex usaa ing rabobank bnpparibas
   ubs schwab fidelity vanguard robinhood etrade coinbase binance kraken stripe quickbooks
   turbotax intuit gmail outlook hotmail fastmail proton protonmail tutanota tuta gmx hey
   whatsapp telegram signal messenger discord slack nhs webmd healthline kp zocdoc teladoc cvs
   walgreens 23andme betterhelp 1password bitwarden lastpass okta`.split(/\s+/),
);

/** Whether pages here are likely to be about the person's money, mail, messages or health. */
export function isPersonal(host: string): boolean {
  if (PERSONAL_WORD.test(host) || PERSONAL_PART.test(host)) return true;
  return host
    .split(".")
    .slice(0, -1)
    .some((part) => PERSONAL_SITES.has(part));
}

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
};

/** The name a choice for this address is saved under. Null for what is not a website. */
export function siteOf(url: string): string | null {
  return /^https?:/i.test(url) ? hostOf(url).replace(/^www\./, "") || null : null;
}

/** The site whose own choice decides about an address, if there is one. */
export function chosenSite(ai: Ai, url: string): string | null {
  for (let at = hostOf(url); at; at = at.includes(".") ? at.slice(at.indexOf(".") + 1) : "") {
    if (Object.hasOwn(ai.sites, at)) return at;
  }
  return null;
}

/** The choice for an address: its own, that of a parent domain, or the usual one. */
export function accessFor(ai: Ai, url: string): SiteAccess {
  const site = chosenSite(ai, url);
  if (site !== null) return ai.sites[site] as SiteAccess;
  return isPersonal(hostOf(url)) ? "ask" : ai.pages;
}
