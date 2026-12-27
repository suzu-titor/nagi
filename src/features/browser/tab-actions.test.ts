// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { session, setSession, setTabs, setWorkspace, tabs } from "../../lib/app-state";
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
