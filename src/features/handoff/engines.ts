/** Asks a search engine and reads pages, in views without any sign-in. */
import { settings } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { allEngines, SEARCH, searchWith } from "../../lib/prefs/search";
import { siteName } from "../shell/sites";

/** Asked in turn when the person's own engine gives nothing, as with a check for robots. */
const OTHER_ENGINES = ["https://duckduckgo.com/?q=%s", "https://search.brave.com/search?q=%s"];
/** Less than this is a notice about cookies or a page that did not load. */
export const LEAST_TEXT = 400;

export const isLocal = (url: string) => /^https?:\/\/(?:localhost|127\.0\.0\.1)[:/]/i.test(url);
export const engineUrl = () => settings()?.searchUrl ?? "https://duckduckgo.com/?q=%s";
const engineName = (url: string) =>
  allEngines(settings()?.search ?? SEARCH).find((e) => e.url === url)?.name ??
  siteName(url.replace("%s", ""));

export interface Results {
  found: { url: string; title: string }[];
  /** The engine that had them. */
  engine: string | null;
  /** Whether any engine could be asked at all. */
  answered: boolean;
}

/** `check` throws when nobody wants it any more. */
export async function searchFor(words: string, check: () => unknown): Promise<Results> {
  const own = engineUrl();
  const engines = isLocal(own) ? [own] : [...new Set([own, ...OTHER_ENGINES])];
  let answered = false;
  for (const url of engines) {
    check();
    try {
      const found = await call("lookup_search", { address: searchWith(url, words) });
      answered = true;
      if (found.length) return { found, engine: engineName(url), answered };
    } catch (cause) {
      console.error(cause);
    }
  }
  return { found: [], engine: null, answered };
}

/** Works through a list, a few at a time. */
export async function each<T>(
  list: T[],
  atOnce: number,
  work: (item: T, at: number) => Promise<void>,
) {
  let next = 0;
  const lane = async () => {
    while (next < list.length) {
      const at = next;
      next += 1;
      await work(list[at] as T, at);
    }
  };
  await Promise.all(Array.from({ length: atOnce }, lane));
}
