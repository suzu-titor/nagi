/** MOCK FIND AND ZOOM. Counts words in the mock's made-up pages. Development only. */
import { emit } from "@tauri-apps/api/event";
import type { Tab, TabRuntime } from "../lib/contracts";
import { pageText } from "./mock-pages";
import type { Handlers } from "./mock-tools";

const SIZES = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

export function mockPageTools(tabs: () => Tab[], live: Map<string, TabRuntime>): Handlers {
  const found = new Map<string, { count: number; at: number }>();
  const tell = (tabId: string) =>
    void emit("browser:find", { tabId, ...(found.get(tabId) ?? { count: 0, at: 0 }) });
  return {
    browser_find: ({ id, text, matchCase }) => {
      const tab = tabs().find((t) => t.id === id);
      const same = (s: string) => (matchCase ? s : s.toLowerCase());
      const words = tab ? pageText(tab.url, tab.title).map(([, said]) => same(said)) : [];
      const count = text ? words.join("\n").split(same(text)).length - 1 : 0;
      found.set(id, { count, at: count ? 1 : 0 });
      tell(id);
      return null;
    },
    browser_find_next: ({ id, back }) => {
      const now = found.get(id);
      if (now) now.at = ((now.at - 1 + (back ? -1 : 1) + now.count) % now.count) + 1;
      tell(id);
      return null;
    },
    browser_find_end: ({ id }) => {
      found.delete(id);
      return null;
    },
    browser_zoom: ({ id, step }) => {
      const page = live.get(id);
      const from = page?.zoom ?? 1;
      const next =
        step === "reset"
          ? 1
          : ((step === "in" ? SIZES.find((s) => s > from) : SIZES.findLast((s) => s < from)) ??
            from);
      if (page) {
        page.zoom = next;
        void emit("browser:tab", page);
      }
      return next;
    },
    app_to_front: () => null,
  };
}
