// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import {
  session,
  setSession,
  setTabGroups,
  setTabs,
  setWorkspace,
  tabs,
} from "../../lib/app-state";
import type { Tab, Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { leaves } from "./places";
import { address, closeTab, openFrom, selectTab } from "./tab-actions";

vi.mock("../../lib/ipc", async (real) => ({ ...(await real()), call: vi.fn(async () => null) }));

it("recognizes sites and local previews", () => {
  expect(address("localhost:8080/a", "")).toBe("http://localhost:8080/a");
  expect(address("example.org", "")).toBe("https://example.org/");
  expect(() => address("file:///test", "")).toThrow();
});
const search = "https://example.org/?q=%s";
it.each(["TypeError: x is undefined", "site:reddit.com best laptop", "define:serendipity"])(
  "searches for words with a colon: %s",
  (text) => expect(address(text, search)).toBe(search.replace("%s", encodeURIComponent(text))),
);
it.each(["node.js", "me@example.com", "3.14", "report.pdf", "recipe:5", "10.5"])(
  "searches for %s, which only looks like a site",
  (text) => expect(address(text, search)).toBe(search.replace("%s", encodeURIComponent(text))),
);
it.each([
  ["192.168.1.1", "http://192.168.1.1/"],
  ["10.0.0.7:8080/a", "http://10.0.0.7:8080/a"],
  ["172.20.0.1", "http://172.20.0.1/"],
  ["nas:5000", "http://nas:5000/"],
  ["printer.local", "http://printer.local/"],
  ["example.org:8443/a?b", "https://example.org:8443/a?b"],
  ["8.8.8.8", "https://8.8.8.8/"],
  ["https://node.js/", "https://node.js/"],
  ["amazon.de", "https://amazon.de/"],
])("opens %s", (text, url) => expect(address(text, search)).toBe(url));
it.each(["about:blank", "javascript:alert(1)", "data:text/html,a", "ftp://a.b/"])(
  "does not open %s",
  (text) => expect(() => address(text, search)).toThrow(),
);
it("encodes a query once", () => {
  expect(address("a & b", "https://example.org/?q=%s")).toBe("https://example.org/?q=a%20%26%20b");
});

it("closes a page only once the next one covers it, and brings the tab back if that fails", async () => {
  const tab = (id: string, position: number) => ({ id, position, workspaceId: "w" }) as Tab;
  setWorkspace({ id: "w" } as Workspace);
  setTabs([tab("a", 0), tab("b", 1)]);
  setSession({ activeTabId: "a", splitTabId: null });
  let covered = () => {};
  leaves("a", new Promise<void>((done) => (covered = done)));
  const closing = closeTab("a");
  expect([tabs.map((t) => t.id), session.activeTabId]).toEqual([["b"], "b"]);
  await Promise.resolve();
  expect(call).not.toHaveBeenCalledWith("tab_close", expect.anything());
  covered();
  await closing;
  expect(call).toHaveBeenCalledWith("tab_close", { id: "a" });
  vi.mocked(call).mockRejectedValueOnce(new Error("busy"));
  await expect(closeTab("b")).rejects.toThrow("busy");
  expect([tabs.map((t) => t.id), session.activeTabId]).toEqual([["b"], "b"]);
});

it("opens links next to their page, behind it when asked, and closing goes back along them", async () => {
  const tab = (id: string, position: number) => ({ id, position, workspaceId: "w" }) as Tab;
  let made = 0;
  vi.mocked(call).mockImplementation((async (command: string) =>
    command === "tab_create" ? tab(`new${++made}`, 9) : null) as typeof call);
  setWorkspace({ id: "w" } as Workspace);
  setTabs([tab("a", 0), tab("b", 1)]);
  setSession({ activeTabId: "a", splitTabId: null });
  await openFrom("a", "https://example.org/1", true);
  await openFrom("a", "https://example.org/2", true);
  expect([tabs.map((t) => t.id), session.activeTabId]).toEqual([["a", "new1", "new2", "b"], "a"]);
  expect(call).toHaveBeenCalledWith("browser_prepare", { id: "new2", beside: "a" });
  expect(call).toHaveBeenLastCalledWith("browser_prepare", expect.anything());
  await openFrom("a", "https://example.org/3");
  expect(session.activeTabId).toBe("new3");
  // The ones opened with it first, then the page they all came from.
  await closeTab("new3");
  expect(session.activeTabId).toBe("new2");
  selectTab("new1");
  await closeTab("new1");
  await closeTab("new2");
  expect(session.activeTabId).toBe("a");
  // Somewhere else by choice, and the places in the list decide again.
  await openFrom("a", "https://example.org/4");
  selectTab("b");
  selectTab("new4");
  await closeTab("new4");
  expect(session.activeTabId).toBe("b");
});

it("goes to the next tab in the list when one closes, and not to a pinned site above it", async () => {
  vi.mocked(call).mockImplementation((async () => null) as typeof call);
  const tab = (id: string, position: number, more: Partial<Tab> = {}) =>
    ({ id, position, workspaceId: "w", pinned: false, ...more }) as Tab;
  setTabs([tab("a", 0), tab("b", 1), tab("c", 2, { pinned: true }), tab("d", 3)]);
  setTabGroups([]);
  setSession({ activeTabId: "b", splitTabId: null });
  await closeTab("b");
  expect(session.activeTabId).toBe("d");
  await closeTab("d");
  expect(session.activeTabId).toBe("a");
  // The tile is left when nothing else is.
  await closeTab("a");
  expect(session.activeTabId).toBe("c");
});

it("opens a link in the half of the split that it was pressed in", async () => {
  vi.mocked(call).mockImplementation((async (command: string) =>
    command === "tab_create"
      ? ({ id: "made", position: 9, workspaceId: "w" } as Tab)
      : null) as typeof call);
  const tab = (id: string, position: number) => ({ id, position, workspaceId: "w" }) as Tab;
  setTabs([tab("left", 0), tab("right", 1)]);
  setSession({ activeTabId: "left", splitTabId: "right" });
  await openFrom("right", "https://example.org/");
  expect([session.activeTabId, session.splitTabId]).toEqual(["left", "made"]);
  // Closed again, the page it came from is back in its half.
  await closeTab("made");
  expect([session.activeTabId, session.splitTabId]).toEqual(["left", "right"]);
  await closeTab("right");
  expect([session.activeTabId, session.splitTabId]).toEqual(["left", null]);
});
