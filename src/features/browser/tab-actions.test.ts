import { expect, it, vi } from "vitest";
import { session, setSession, setTabs, setWorkspace, tabs } from "../../lib/app-state";
import type { Tab, Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { leaves } from "./places";
import { address, closeTab } from "./tab-actions";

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
