import { fill } from "./fill";

export interface SearchEngine {
  id: string;
  name: string;
  /** An https address with %s where the words go. */
  url: string;
  /** Typed before the words, such as "w" in "w tides". Empty for none. */
  keyword: string;
}

export const ENGINES: readonly SearchEngine[] = [
  { id: "duckduckgo", name: "DuckDuckGo", url: "https://duckduckgo.com/?q=%s", keyword: "d" },
  { id: "google", name: "Google", url: "https://www.google.com/search?q=%s", keyword: "g" },
  { id: "bing", name: "Bing", url: "https://www.bing.com/search?q=%s", keyword: "b" },
  { id: "brave", name: "Brave Search", url: "https://search.brave.com/search?q=%s", keyword: "br" },
];

/** `searchUrl` in Settings stays the one that is used when no keyword is typed. */
export interface Search {
  /** Added by the person. */
  engines: SearchEngine[];
  /** Keywords given to the built-in engines, by id. */
  keywords: Record<string, string>;
  /** What the address field offers while typing. All of it comes from this computer. */
  suggest: { tabs: boolean; bookmarks: boolean; history: boolean };
}

export const SEARCH: Search = {
  engines: [],
  keywords: {},
  suggest: { tabs: true, bookmarks: true, history: true },
};

const isEngine = (v: unknown): v is SearchEngine =>
  typeof v === "object" &&
  v !== null &&
  ["id", "name", "url", "keyword"].every((k) => typeof (v as never)[k] === "string") &&
  /^https?:\/\/.+%s/i.test((v as SearchEngine).url);

export function normalizeSearch(saved: unknown): Search {
  const search = fill(SEARCH, saved);
  const given = (saved as Partial<Search> | null)?.keywords;
  return {
    ...search,
    engines: search.engines.filter(isEngine),
    keywords: Object.fromEntries(
      Object.entries(given && typeof given === "object" ? given : {}).filter(
        ([, v]) => typeof v === "string",
      ),
    ),
  };
}
