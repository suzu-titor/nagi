/** Finding on a page, how large its site is shown, and what Nagi says through Windows. */

export interface PageToolCommands {
  /**
   * Looks for words on a page and goes to the first place after where the reader is. What it
   * finds follows as `browser:find`. No words ends the search.
   */
  browser_find: [{ id: string; text: string; matchCase: boolean }, null];
  browser_find_next: [{ id: string; back: boolean }, null];
  browser_find_end: [{ id: string }, null];
  /** For every page of the site, now and later. Returns the new size, 1 being the usual one. */
  browser_zoom: [{ id: string; step: "in" | "out" | "reset" }, number];
  /** Brings Nagi's window to the front, for someone who chose one of its notifications. */
  app_to_front: [undefined, null];
}

export interface PageToolEvents {
  /** `at` counts from 1, and is 0 while no place is chosen. */
  "browser:find": { tabId: string; count: number; at: number };
}
