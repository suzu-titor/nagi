/** What every widget may use of the page it is on. */
import { createContext, useContext } from "solid-js";
import type { ShellController } from "../shell/controller";

export interface PageContext {
  shell: ShellController;
  /** The tab this page belongs to. */
  tabId: () => string | undefined;
  /** The colours under the words, for choices that must stay readable. */
  under: () => string[];
}

export const Page = createContext<PageContext>();

export function usePage(): PageContext {
  const page = useContext(Page);
  if (!page) throw new Error("A widget was drawn outside the new tab page.");
  return page;
}
