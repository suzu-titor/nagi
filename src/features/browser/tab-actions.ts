import { reconcile } from "solid-js/store";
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
export async function reopenTab(id?: string) {
  const workspaceId = workspace()?.id;
  if (workspaceId) return add(await call("tab_reopen", { workspaceId, id }));
}
export async function closeTab(id: string | null = session.activeTabId) {
  if (!id) return;
  await call("tab_close", { id });
  const index = tabs.findIndex((t) => t.id === id);
  if (index < 0) return;
  setTabs(reconcile(tabs.filter((t) => t.id !== id)));
  setRuntime((state) => {
    const next = { ...state };
    Reflect.deleteProperty(next, id);
    return reconcile(next)(state);
  });
  if (session.activeTabId === id) {
    setSession({
      activeTabId: session.splitTabId ?? tabs[Math.min(index, tabs.length - 1)]?.id ?? null,
      splitTabId: null,
    });
  } else if (session.splitTabId === id) setSession("splitTabId", null);
  saveSession();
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
    if (session.activeTabId === tabId || session.splitTabId === tabId) void newTab(url);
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
