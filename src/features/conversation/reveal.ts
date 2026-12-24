import { tabs, workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";

/**
 * "changed": the page is open, but this text is no longer on it. "stopped":
 * something newer was asked for, so this one has nothing left to say.
 */
export type RevealResult = "shown" | "changed" | "failed" | "stopped";

interface Passage {
  url: string;
  text: string;
  tabId?: string | null;
}

let open: (url: string | null, tabId: string | null) => Promise<void> = async () => {};
/** The shell says how to bring a page into view. A null url means the tab is already open. */
export const onRevealPage = (show: typeof open) => {
  open = show;
};

const LOAD_LIMIT = 12_000;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

let latest = 0;
/** The page that was last opened for a passage, so a second click does not open it twice. */
let opened: { url: string; at: number } | null = null;

/** Stops looking for a passage. The page stays where it is. */
export function stopReveal(): void {
  latest += 1;
}

/** Goes to a passage in its page, opening the page again if it was closed. */
export async function reveal({ url, text, tabId = null }: Passage): Promise<RevealResult> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return "failed";
  latest += 1;
  const mine = latest;
  const stopped = () => mine !== latest || workspace()?.id !== workspaceId;
  const look = () => call("browser_reveal", { workspaceId, tabId, url, text });
  try {
    let found = await look();
    if (stopped()) return "stopped";
    if (found.status !== "not_open") {
      await open(null, found.tabId);
      if (found.status !== "hidden") return found.status;
    }
    const underWay =
      found.status === "hidden" || (opened?.url === url && Date.now() - opened.at < LOAD_LIMIT);
    if (!underWay) {
      opened = { url, at: Date.now() };
      // A saved tab that has not been shown since launch is not open yet either.
      const saved = tabs.find((t) => t.id === tabId && t.url.startsWith(url));
      await open(saved ? null : url, saved?.id ?? null);
    }
    // The page's text can arrive well after the page itself.
    const end = Date.now() + LOAD_LIMIT;
    while (Date.now() < end) {
      await pause(400);
      if (stopped()) return "stopped";
      found = await look();
      if (stopped()) return "stopped";
      if (found.status === "shown") return "shown";
    }
    return found.status === "changed" ? "changed" : "failed";
  } catch {
    return stopped() ? "stopped" : "failed";
  } finally {
    if (mine === latest) opened = null;
  }
}
