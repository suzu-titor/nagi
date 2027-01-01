export const SUGGESTION_LIMIT = 6;

export type SuggestionKind = "tab" | "bookmark" | "pinned" | "shortcut" | "note" | "history";

export interface Suggestion {
  url: string;
  title: string;
  kind: SuggestionKind;
  tabId?: string;
}

export interface SuggestionPage {
  url: string;
  title: string;
}

export interface SuggestionTab extends SuggestionPage {
  id: string;
}

export interface SuggestionSources {
  tabs?: SuggestionTab[];
  bookmarks?: SuggestionPage[];
  pinned?: SuggestionPage[];
  shortcuts?: SuggestionPage[];
  notes?: SuggestionPage[];
  history?: SuggestionPage[];
}

const KIND_ORDER: Record<SuggestionKind, number> = {
  tab: 0,
  bookmark: 1,
  pinned: 2,
  shortcut: 3,
  note: 4,
  history: 5,
};

const NEW_TAB = "nagi:newtab";

function canon(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

function hostOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** A page taken apart for matching: its host, its words with a space before each, and all of it. */
interface Parts {
  host: string;
  words: string;
  all: string;
}
function partsOf(url: string, title: string): Parts {
  // Every address starts with http, so the scheme says nothing about a match.
  const place = url.replace(/^https?:\/\/(www\.)?/i, "");
  return {
    host: hostOf(url),
    words: ["", ...wordsOf(title), ...wordsOf(place)].join(" "),
    all: `${title} ${place}`.toLowerCase(),
  };
}
/** Kept for each page, because thousands of bookmarks are asked again with every letter. */
const known = new WeakMap<SuggestionPage, Parts & { url: string; title: string }>();
function knownParts(page: SuggestionPage): Parts {
  const { url, title } = page;
  const had = known.get(page);
  if (had && had.url === url && had.title === title) return had;
  const parts = { ...partsOf(url, title), url, title };
  known.set(page, parts);
  return parts;
}

function scoreOf(q: string, { host, words, all }: Parts): number | null {
  if (host.startsWith(q)) return 0;
  // No word has a space in it, so words that were typed together are looked for as they stand.
  if (!q.includes(" ") && words.includes(` ${q}`)) return 1;
  // A pasted full address still matches; "http" alone does not.
  const typed = q.replace(/^https?:\/\/(www\.)?/, "");
  return typed && all.includes(typed) ? 2 : null;
}

/** Host prefix is 0, a word prefix is 1, any other substring is 2. */
export function matchScore(query: string, url: string, title: string): number | null {
  const q = query.trim().toLowerCase();
  return q ? scoreOf(q, partsOf(url, title)) : null;
}

function usable(url: string): boolean {
  return url !== "" && url !== NEW_TAB;
}

/**
 * Ranks pages already known on this machine. Duplicate addresses keep the
 * stronger kind, and open tabs win so choosing one can switch to it.
 */
export function rankSuggestions(
  query: string,
  sources: SuggestionSources,
  limit = SUGGESTION_LIMIT,
): Suggestion[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const ranked: { item: Suggestion; score: number; order: number }[] = [];
  const seen = new Map<string, number>();
  let order = 0;

  const consider = (kind: SuggestionKind, page: SuggestionPage, tabId?: string) => {
    if (!usable(page.url)) return;
    const score = scoreOf(q, knownParts(page));
    if (score === null) return;
    const key = canon(page.url);
    const item: Suggestion = {
      url: page.url,
      title: page.title.trim() || hostOf(page.url) || page.url,
      kind,
      tabId,
    };
    const previous = seen.get(key);
    if (previous !== undefined) {
      const current = ranked[previous];
      if (!current) return;
      const betterScore = score < current.score;
      const betterKind =
        score === current.score && KIND_ORDER[kind] < KIND_ORDER[current.item.kind];
      if (betterScore || betterKind) ranked[previous] = { item, score, order: current.order };
      return;
    }
    seen.set(key, ranked.length);
    ranked.push({ item, score, order: order++ });
  };

  for (const tab of sources.tabs ?? []) consider("tab", tab, tab.id);
  for (const page of sources.bookmarks ?? []) consider("bookmark", page);
  for (const page of sources.pinned ?? []) consider("pinned", page);
  for (const page of sources.shortcuts ?? []) consider("shortcut", page);
  for (const page of sources.notes ?? []) consider("note", page);
  for (const page of sources.history ?? []) consider("history", page);

  return ranked
    .sort(
      (a, b) =>
        a.score - b.score || KIND_ORDER[a.item.kind] - KIND_ORDER[b.item.kind] || a.order - b.order,
    )
    .slice(0, limit)
    .map((row) => row.item);
}

const bare = (url: string) => url.replace(/^https?:\/\//i, "").replace(/^www\./i, "");

/**
 * The rest of an address that begins with what was typed, and where it leads. The site by itself
 * comes first, and a page on it only once its path is being typed. What a page was asked for, after
 * a question mark, is never guessed.
 */
export function completion(
  typed: string,
  items: readonly Suggestion[],
): { rest: string; url: string } | null {
  const begun = bare(typed).toLowerCase();
  if (!begun || /\s/.test(typed)) return null;
  // An address that is known already is meant as it stands.
  if (items.some(({ url }) => bare(url) === bare(typed))) return null;
  for (const { url } of items) {
    const host = bare(url).split(/[/?#]/)[0] ?? "";
    if (host.length > begun.length && host.toLowerCase().startsWith(begun))
      return { rest: host.slice(begun.length), url: new URL(url).origin };
    const whole = bare(url);
    const rest = whole.slice(begun.length);
    if (begun.length > host.length && rest && whole.startsWith(bare(typed)))
      if (!/[?#]/.test(rest) || /[?#]/.test(typed)) return { rest, url };
  }
  return null;
}
