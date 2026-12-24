import { tabs, workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";

/** "changed": the page is open, but this text is no longer on it. */
export type RevealResult = "shown" | "changed" | "failed";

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

/** Goes to a passage in its page, opening the page again if it was closed. */
export async function reveal({ url, text, tabId = null }: Passage): Promise<RevealResult> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return "failed";
  const look = () => call("browser_reveal", { workspaceId, tabId, url, text });
  try {
    let found = await look();
    if (found.status !== "not_open") {
      await open(null, found.tabId);
      return found.status;
    }
    // A saved tab that has not been shown since launch is not open yet either.
    const saved = tabs.find((t) => t.id === tabId && t.url.startsWith(url));
    await open(saved ? null : url, saved?.id ?? null);
    // The page's text can arrive well after the page itself.
    const end = Date.now() + LOAD_LIMIT;
    while (Date.now() < end && workspace()?.id === workspaceId) {
      await pause(400);
      found = await look();
      if (found.status === "shown") return "shown";
    }
    return found.status === "changed" ? "changed" : "failed";
  } catch {
    return "failed";
  }
}
