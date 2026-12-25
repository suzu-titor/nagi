import { fill } from "./fill";

/** Sizes a page can have to start with, in percent. */
export const PAGE_SIZES = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300] as const;

export interface Pages {
  /** For every site the person has not zoomed, in percent. */
  zoom: number;
}

export const PAGES: Pages = { zoom: 100 };

export function normalizePages(saved: unknown): Pages {
  const pages = fill(PAGES, saved);
  return { zoom: PAGE_SIZES.find((size) => size === pages.zoom) ?? PAGES.zoom };
}
