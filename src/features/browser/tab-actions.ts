import { batch } from "solid-js";
import { reconcile } from "solid-js/store";
import {
  closingTabs,
  previewTabId,
  saveSession,
  session,
  setRuntime,
  setSession,
  setTabs,
  settings,
  tabClosed,
  tabGroups,
  tabs,
  workspace,
} from "../../lib/app-state";
import type { Tab } from "../../lib/contracts";
import { AppError, call, on } from "../../lib/ipc";
import { keywordSearch, SEARCH } from "../../lib/prefs/search";
import { elsewhere } from "../../lib/windows";
import { showToast } from "../../ui";
import { silenced } from "../player/state";
import { attempt } from "../shell/data";
import { type Arrangement, arrange, sortTabs } from "../shell/reorder";
import { siteName } from "../shell/sites";
import { newBuild } from "../t3/state";
import { forgetCorners } from "./corners";
import { forgetFind, pageMoved } from "./find";
import { forgetPage, outOfSight } from "./places";

/** The page each tab was opened from, for as long as the person stays among those tabs. */
const openers = new Map<string, string>();
export function selectTab(id: string) {
  if (!tabs.some((t) => t.id === id)) return;
  const [now, from] = [session.activeTabId ?? "", openers.get(id)];
  const family = from === now || openers.get(now) === id || (from && from === openers.get(now));
  if (id !== now && !family) openers.clear();
  if (session.splitTabId === id) setSession({ activeTabId: id, splitTabId: session.activeTabId });
  else setSession("activeTabId", id);
  saveSession();
}
function add(tab: Tab | null) {
  if (!tab || tab.workspaceId !== workspace()?.id) return;
  if (!tabs.some((t) => t.id === tab.id))
    setTabs(reconcile([...tabs, tab].sort((a, b) => a.position - b.position)));
  selectTab(tab.id);
  return tab;
}
export async function newTab(url = "nagi:newtab") {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return;
  const made = await call("tab_create", { workspaceId, url });
  const before = session.splitTabId && session.activeTabId;
  const added = add(made);
  // In a split it takes the place of a page, which comes back when it is closed.
  if (added && before) openers.set(added.id, before);
  return added;
}
/** The place after a page's tab and the ones it has already opened. */
function placeAfter(id: string, rest: readonly Tab[]): number {
  let at = rest.findIndex((t) => t.id === id) + 1;
  while (openers.get(rest[at]?.id ?? "") === id) at += 1;
  return Math.max(at, rest.filter((t) => t.pinned).length);
}
/** Opens an address from a page, in a tab next to that page's and, if asked, behind it. */
export async function openFrom(id: string, url: string, behind = false) {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return;
  const added = await call("tab_create", { workspaceId, url });
  const from = tabs.find((t) => t.id === id);
  if (added.workspaceId !== workspace()?.id) return;
  const sorted = sortTabs([...tabs, added]);
  const next = from
    ? arrange(
        sorted,
        [added.id],
        placeAfter(
          id,
          sorted.filter((t) => t.id !== added.id),
        ),
        from.pinned ? null : (from.groupId ?? null),
      )
    : null;
  batch(() => {
    if (from) openers.set(added.id, id);
    setTabs(reconcile(next ? placed([...tabs, added], next) : [...tabs, added]));
    if (behind) return;
    // Beside the page it came from, in the half that page is in.
    if (session.splitTabId === id) {
      setSession("splitTabId", added.id);
      saveSession();
    } else selectTab(added.id);
  });
  if (next) await call("tab_reorder", { workspaceId, ...next });
  if (behind) await call("browser_prepare", { id: added.id, beside: id });
}
/** The tabs in the places and groups they are given. */
const placed = (all: readonly Tab[], next: Arrangement): Tab[] =>
  all
    .map((t) => {
      const position = next.ids.indexOf(t.id);
      return { ...t, position, groupId: next.groups[position] ?? null };
    })
    .sort((a, b) => a.position - b.position);
/** Which tab comes when this one closes: what it opened, what was opened with it, its page. */
function heir(id: string): string | undefined {
  const [sorted, from] = [sortTabs(tabs), openers.get(id)];
  const at = sorted.findIndex((t) => t.id === id);
  const kin = (t: Tab) => openers.get(t.id) === id || (from && openers.get(t.id) === from);
  const next = sorted.slice(at + 1).find(kin) ?? sorted.slice(0, at).findLast(kin);
  return (next ?? sorted.find((t) => t.id === from))?.id;
}
/** The next tab in the list as it is seen, before one that is a tile or folded away. */
function besideOnScreen(id: string): string | undefined {
  const sorted = sortTabs(tabs);
  const at = sorted.findIndex((t) => t.id === id);
  const folded = new Set(tabGroups.filter((g) => g.collapsed).map((g) => g.id));
  const seen = (t: Tab) => !t.pinned && !(t.groupId && folded.has(t.groupId));
  const [after, before] = [sorted.slice(at + 1), sorted.slice(0, Math.max(0, at)).reverse()];
  return (after.find(seen) ?? before.find(seen) ?? after[0] ?? before[0])?.id;
}
export async function reopenTab(id?: string) {
  const workspaceId = workspace()?.id;
  // One that is still being closed is the one meant.
  await closing;
  if (workspaceId) return add(await call("tab_reopen", { workspaceId, id }));
}
let closing: Promise<unknown> = Promise.resolve();
export async function closeTab(id: string | null = session.activeTabId) {
  if (!id) return;
  const index = tabs.findIndex((t) => t.id === id);
  const gone = tabs[index] && { ...tabs[index] };
  // The next tab first, and the page only once that one covers it, so there is never a gap.
  if (gone) {
    const next = heir(id) ?? besideOnScreen(id);
    // In a split the page it came from goes back into its half.
    const from = session.splitTabId ? openers.get(id) : undefined;
    const back = tabs.some((t) => t.id === from) ? from : undefined;
    batch(() => {
      setTabs(reconcile(tabs.filter((t) => t.id !== id)));
      if (session.activeTabId === id) {
        if (back && back !== session.splitTabId) setSession("activeTabId", back);
        else setSession({ activeTabId: session.splitTabId ?? next ?? null, splitTabId: null });
      } else if (session.splitTabId === id) {
        setSession("splitTabId", (back !== session.activeTabId && back) || null);
      }
    });
    saveSession();
  }
  closingTabs.add(id);
  const closed = outOfSight(id).then(() => call("tab_close", { id }));
  closing = Promise.allSettled([closing, closed]);
  try {
    await closed;
  } catch (e) {
    closingTabs.delete(id);
    if (gone) add(gone);
    throw e;
  }
  closingTabs.delete(id);
  tabClosed();
  silenced(id);
  forgetPage(id);
  forgetFind(id);
  forgetCorners(id);
  openers.delete(id);
  setRuntime((state) => {
    const next = { ...state };
    Reflect.deleteProperty(next, id);
    return reconcile(next)(state);
  });
}
/** This computer and the devices beside it, such as a router or a printer, which rarely have https. */
const NEAR =
  /^(?:localhost|[^:/?#]+\.(?:localhost|local|lan|home\.arpa)|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[::1\]|[a-z\d-]+(?=:\d{2,5}(?:[/?#]|$)))(?=[:/?#]|$)/i;
/** A name of a site, with a port, or a path if it has one. */
const SITE = /^[^:/?#@]+\.[^:/?#@]+(:\d+)?([/?#]|$)/;
/** What looks like the name of a site and is a file, a program or a number. */
const NO_SITE =
  /^(?:[\d.]*|.*\.(?:jsx?|tsx?|css|html?|json|txt|pdf|exe|dll|docx?|xlsx?|pptx?|png|jpe?g|gif|csv|xml|ya?ml|toml|ini|log|bat|cpp|vue|java))$/i;
const WHOLE = /^(?:\d+\.){3}\d+$/;
/** Addresses that Nagi does not open. Other words with a colon are something to search for. */
const OTHER =
  /^(?:[a-z][a-z\d+.-]*:\/\/|(?:about|data|file|javascript|vbscript|blob|view-source):\S)/i;

export function address(text: string, template: string) {
  const input = text.trim();
  if (!input) return null;
  const web = /^https?:\/\//i.test(input);
  const near = NEAR.test(input);
  const site = SITE.test(input) && (!NO_SITE.test(input) || WHOLE.test(input));
  if (!/\s/.test(input) && (web || near || site)) {
    try {
      const url = new URL(web ? input : (near ? "http://" : "https://") + input);
      if (url.protocol === "http:" || url.protocol === "https:") return url.href;
    } catch {}
  }
  if (!web && !/\s/.test(input) && OTHER.test(input))
    throw new AppError("invalid", "Nagi opens web addresses that start with http or https.");
  const query = encodeURIComponent(input);
  return /%s|\{query\}/.test(template) ? template.replace(/%s|\{query\}/, query) : template + query;
}
export async function navigateInput(text: string, id: string | null = session.activeTabId) {
  const url =
    keywordSearch(settings()?.search ?? SEARCH, text) ??
    address(text, settings()?.searchUrl ?? "https://duckduckgo.com/?q=%s");
  if (!url) return;
  if (!id || !tabs.some((t) => t.id === id)) {
    // Build has no tab in use while Browse is in a window of its own.
    const away = session.layout === "build" && newBuild();
    if (away && elsewhere("browse", { kind: "page", url })) return;
    await newTab(url);
    return;
  }
  await call("browser_navigate", { id, url });
  setTabs((t) => t.id === id && t.url === "nagi:newtab", { url, title: "" });
}
export async function attachBrowserEvents() {
  const offTab = await on("browser:tab", (page) => {
    if (page.id !== previewTabId() && !tabs.some((t) => t.id === page.id)) return;
    pageMoved(page);
    setRuntime(page.id, reconcile(page));
    setTabs((t) => t.id === page.id, { url: page.url, title: page.title });
  });
  const offPopup = await on("browser:popup", ({ tabId, url, behind }) => {
    if (session.activeTabId === tabId || session.splitTabId === tabId)
      void attempt("Couldn't open that link", () => openFrom(tabId, url, behind));
  });
  const offOutside = await on("browser:outside", ({ tabId, from, scheme, program }) => {
    if (session.activeTabId !== tabId && session.splitTabId !== tabId) return;
    if (!program)
      return showToast(`No program on this computer opens ${scheme} links.`, { error: true });
    showToast(`${siteName(from) || "This page"} wants to open ${program}`, {
      key: "outside",
      action: {
        label: "Open",
        run: () =>
          void attempt(`Couldn't open ${program}`, () =>
            call("browser_open_outside", { id: tabId, scheme }),
          ),
      },
    });
  });
  const offHangs = await on("browser:hangs", ({ tabId }) => {
    const tab = tabs.find((t) => t.id === tabId);
    if (!tab || (session.activeTabId !== tabId && session.splitTabId !== tabId)) return;
    showToast(`${siteName(tab.url) || "This page"} has stopped responding.`, {
      key: `hangs-${tabId}`,
      action: {
        label: "Reload",
        run: () =>
          void attempt("Couldn't reload that page", () => call("browser_reload", { id: tabId })),
      },
    });
  });
  const offClose = await on("browser:close", ({ tabId }) => {
    if (tabs.some((t) => t.id === tabId)) void closeTab(tabId);
  });
  return () => {
    offTab();
    offPopup();
    offOutside();
    offHangs();
    offClose();
  };
}
