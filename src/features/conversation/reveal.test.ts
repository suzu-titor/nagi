import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tab, TabRuntime, Workspace } from "../../lib/contracts";

type Found = { status: "shown" | "changed" | "hidden" | "not_open"; tabId: string | null };
const core = vi.hoisted(() => ({
  find: (() => ({ status: "not_open", tabId: null })) as () => unknown,
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: async (name: string) => (name === "browser_reveal" ? core.find() : null),
}));

const { setRuntime, setTabs, setWorkspace } = await import("../../lib/app-state");
const { onRevealPage, reveal, samePage, stopReveal } = await import("./reveal");

const URL = "https://tides.example.com/sill";
const tab = (id: string, url: string): Tab => ({
  ...{ id, workspaceId: "w1", url, title: id, position: 0, pinned: false },
  ...{ scrollY: 0, lastActiveAt: 1 },
});
const page = (id: string, patch: Partial<TabRuntime> = {}): TabRuntime => ({
  ...{ id, url: URL, title: id, favicon: null, loading: false, canGoBack: false },
  ...{ canGoForward: false, live: true, audible: false, zoom: 1, pdf: false, error: null },
  ...patch,
});
const found = (status: Found["status"], tabId: string | null = null): Found => ({ status, tabId });
const open = vi.fn(async (_url: string | null, _tabId: string | null) => {});
const missed = vi.fn();
const passage = { url: URL, text: "It dries at low water.", tabId: "read" };

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  onRevealPage(open, missed);
  setWorkspace({ id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace);
  setTabs(reconcile([]));
  setRuntime(reconcile({}));
});
afterEach(() => vi.useRealTimers());

describe("going back to a passage", () => {
  it("brings the tab that shows it into view", async () => {
    core.find = () => found("shown", "other");
    expect(await reveal(passage)).toBe("shown");
    expect(open.mock.calls).toEqual([[null, "other"]]);
  });

  it("opens a closed page again, once, and waits for its text", async () => {
    core.find = () => found("not_open");
    const first = reveal(passage);
    await vi.advanceTimersByTimeAsync(500);
    const second = reveal({ ...passage, text: "Another passage." });
    await vi.advanceTimersByTimeAsync(500);
    core.find = () => found("shown", "new");
    await vi.advanceTimersByTimeAsync(500);
    expect(await first).toBe("stopped");
    expect(await second).toBe("shown");
    expect(open.mock.calls).toEqual([[URL, null]]);
    expect(missed).not.toHaveBeenCalled();
  });

  it("wakes the sleeping tab a notebook's source came from instead of opening a second", async () => {
    setTabs(
      reconcile([tab("elsewhere", "https://tides.example.com/"), tab("asleep", `${URL}#top`)]),
    );
    core.find = () => found("not_open");
    const going = reveal({ url: URL, text: passage.text });
    await vi.advanceTimersByTimeAsync(100);
    core.find = () => found("shown", "asleep");
    await vi.advanceTimersByTimeAsync(500);
    expect(await going).toBe("shown");
    expect(open.mock.calls).toEqual([[null, "asleep"]]);
  });

  it("shows a page that was open behind another one, and believes it at once", async () => {
    setTabs(reconcile([tab("read", URL)]));
    setRuntime("read", page("read"));
    core.find = () => found("hidden", "read");
    const going = reveal(passage);
    await vi.advanceTimersByTimeAsync(250);
    expect(open.mock.calls).toEqual([[null, "read"]]);
    core.find = () => found("changed", "read");
    await vi.advanceTimersByTimeAsync(100);
    expect(await going).toBe("changed");
    expect(missed.mock.calls).toEqual([["changed"]]);
  });

  it("lets a page that is still loading finish before saying it changed", async () => {
    setTabs(reconcile([tab("read", URL)]));
    setRuntime("read", page("read", { loading: true }));
    core.find = () => found("changed", "read");
    const going = reveal(passage);
    await vi.advanceTimersByTimeAsync(1_000);
    core.find = () => found("shown", "read");
    await vi.advanceTimersByTimeAsync(100);
    expect(await going).toBe("shown");
    expect(missed).not.toHaveBeenCalled();
  });

  it("does not mistake the tab it was read in for the page after it moved on", async () => {
    setTabs(reconcile([tab("read", `${URL}/history`)]));
    core.find = () => found("not_open");
    void reveal(passage);
    await vi.advanceTimersByTimeAsync(100);
    expect(open.mock.calls).toEqual([[URL, null]]);
    stopReveal();
  });

  it("says a page changed soon after it has loaded, not only when time is up", async () => {
    setTabs(reconcile([tab("read", URL)]));
    core.find = () => found("not_open");
    const going = reveal(passage);
    await vi.advanceTimersByTimeAsync(100);
    setRuntime("read", page("read", { loading: true }));
    core.find = () => found("changed", "read");
    await vi.advanceTimersByTimeAsync(3_000);
    setRuntime("read", "loading", false);
    const done = vi.fn();
    void going.then(done);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(done).toHaveBeenCalledWith("changed");
    expect(missed).toHaveBeenCalledWith("changed");
  });

  it("gives up at once on a page that can't be loaded", async () => {
    setTabs(reconcile([tab("read", URL)]));
    core.find = () => found("not_open");
    const going = reveal(passage);
    setRuntime("read", page("read", { error: { code: "offline", message: "" } }));
    await vi.advanceTimersByTimeAsync(900);
    expect(await going).toBe("failed");
    expect(missed).toHaveBeenCalledWith("failed");
  });

  it("has nothing to say once the person has stopped it", async () => {
    core.find = () => found("not_open");
    const going = reveal(passage);
    await vi.advanceTimersByTimeAsync(100);
    stopReveal();
    await vi.advanceTimersByTimeAsync(500);
    expect(await going).toBe("stopped");
    expect(missed).not.toHaveBeenCalled();
  });
});

describe("whether a tab shows the same page", () => {
  it("ignores fragments, and compares the rest", () => {
    expect(samePage(`${URL}#low`, URL)).toBe(true);
    expect(samePage("https://tides.example.com/", "https://tides.example.com/")).toBe(true);
    expect(samePage(`${URL}/more`, URL)).toBe(false);
    expect(samePage(`${URL}?page=2`, `${URL}?page=1`)).toBe(false);
    expect(samePage("nagi:newtab", URL)).toBe(false);
  });

  it("allows for a parameter that was removed when saving, only where it was read", () => {
    expect(samePage(`${URL}?token=x`, URL)).toBe(false);
    expect(samePage(`${URL}?token=x`, URL, true)).toBe(true);
  });
});
