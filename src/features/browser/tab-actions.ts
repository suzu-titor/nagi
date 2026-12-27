import { batch } from "solid-js";
import { produce, reconcile } from "solid-js/store";
import {
  previewTabId,
  saveSession,
  session,
  setRuntime,
  setSession,
  setTabs,
  settings,
  tabs,
  workspace,
} from "../../lib/app-state";
import type { Tab } from "../../lib/contracts";
import { AppError, call, on } from "../../lib/ipc";
import { keywordSearch, SEARCH } from "../../lib/prefs/search";
import { arrange, sortTabs } from "../shell/reorder";
import { forgetLook, outOfSight } from "./places";

export function selectTab(id: string) {
  if (!tabs.some((t) => t.id === id)) return;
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
  if (workspaceId) return add(await call("tab_create", { workspaceId, url }));
}
/** Opens an address from a page. A page in a group has what it opens next to it. */
async function openFrom(id: string, url: string) {
  const added = await newTab(url);
  const from = tabs.find((t) => t.id === id);
  if (!added || !from?.groupId) return;
  const sorted = sortTabs(tabs);
  const at = sorted.filter((t) => t.id !== added.id).findIndex((t) => t.id === id) + 1;
  const next = arrange(sorted, [added.id], at, from.groupId);
  if (!next) return;
  await call("tab_reorder", { workspaceId: added.workspaceId, ...next });
  setTabs(
    (t) => next.ids.includes(t.id),
    produce((t) => {
      const place = next.ids.indexOf(t.id);
      t.position = place;
      t.groupId = next.groups[place] ?? null;
    }),
  );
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
    batch(() => {
      setTabs(reconcile(tabs.filter((t) => t.id !== id)));
      if (session.activeTabId === id) {
        setSession({
          activeTabId: session.splitTabId ?? tabs[Math.min(index, tabs.length - 1)]?.id ?? null,
          splitTabId: null,
        });
      } else if (session.splitTabId === id) setSession("splitTabId", null);
    });
    saveSession();
  }
  const closed = outOfSight(id).then(() => call("tab_close", { id }));
  closing = Promise.allSettled([closing, closed]);
  try {
    await closed;
  } catch (e) {
    if (gone) add(gone);
    throw e;
  }
  forgetLook(id);
  setRuntime((state) => {
    const next = { ...state };
    Reflect.deleteProperty(next, id);
    return reconcile(next)(state);
  });
}
export function address(text: string, template: string) {
  const input = text.trim();
  if (!input) return null;
  const local = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])(?=[:/?#]|$)/i.test(input);
  if (
    !/\s/.test(input) &&
    (local || /^https?:\/\//i.test(input) || /^[^:/?#]+\.[^:/?#]+(:\d+)?([/?#]|$)/.test(input))
  ) {
    try {
      const url = new URL(
        /^https?:\/\//i.test(input) ? input : (local ? "http://" : "https://") + input,
      );
      if (url.protocol === "http:" || url.protocol === "https:") return url.href;
    } catch {}
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(input))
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
    await newTab(url);
    return;
  }
  await call("browser_navigate", { id, url });
  setTabs((t) => t.id === id && t.url === "nagi:newtab", { url, title: "" });
}
export async function attachBrowserEvents() {
  const offTab = await on("browser:tab", (page) => {
    if (page.id !== previewTabId() && !tabs.some((t) => t.id === page.id)) return;
    setRuntime(page.id, reconcile(page));
    setTabs((t) => t.id === page.id, { url: page.url, title: page.title });
  });
  const offPopup = await on("browser:popup", ({ tabId, url }) => {
    if (session.activeTabId === tabId || session.splitTabId === tabId) void openFrom(tabId, url);
  });
  const offClose = await on("browser:close", ({ tabId }) => {
    if (tabs.some((t) => t.id === tabId)) void closeTab(tabId);
  });
  return () => {
    offTab();
    offPopup();
    offClose();
  };
}
