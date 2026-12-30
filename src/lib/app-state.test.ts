import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionState, Tab, Workspace } from "./contracts";
import { defaultSession } from "./session";

vi.mock("./ipc", () => ({
  call: vi.fn(),
  AppError: class AppError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message);
      this.name = "AppError";
    }
  },
}));

import {
  closingTabs,
  flushSession,
  openWorkspace,
  session,
  setSession,
  setTabs,
  setWorkspace,
  syncTabs,
  tabs,
  workspace,
} from "./app-state";
import { call } from "./ipc";

const project = (id: string): Workspace => ({
  id,
  name: id,
  path: `/${id}`,
  trusted: false,
  createdAt: 1,
  lastOpenedAt: 1,
});

const sessionFor = (layout: SessionState["layout"]): SessionState => ({
  ...defaultSession(),
  layout,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("workspace switching", () => {
  beforeEach(() => {
    vi.mocked(call).mockReset();
    setWorkspace(null);
    setSession(reconcile(defaultSession()));
  });

  afterEach(async () => {
    await flushSession().catch(() => {});
    setWorkspace(null);
  });

  it("keeps the project the person opened last when two opens overlap", async () => {
    const first = deferred<Workspace>();
    const second = deferred<Workspace>();
    vi.mocked(call).mockImplementation(async (command, args) => {
      if (command === "workspace_touch") {
        const id = (args as { id: string }).id;
        return id === "a" ? first.promise : second.promise;
      }
      if (command === "session_load") {
        const id = (args as { workspaceId: string }).workspaceId;
        return sessionFor(id === "a" ? "browse" : "build");
      }
      if (command === "tab_list") return [];
      if (command === "browser_hide_all" || command === "session_save") return null;
      return null;
    });

    const openingA = openWorkspace(project("a"));
    const openingB = openWorkspace(project("b"));
    second.resolve(project("b"));
    await openingB;
    first.resolve(project("a"));
    await openingA;

    expect(workspace()?.id).toBe("b");
    expect(session.layout).toBe("build");
  });
});

describe("the tabs of a project", () => {
  const tab = (id: string, lastActiveAt = 0) =>
    ({ id, workspaceId: "a", position: 0, lastActiveAt, pinned: false }) as Tab;
  const answers = (list: () => Promise<Tab[]> | Tab[], activeTabId: string | null) =>
    vi.mocked(call).mockImplementation((async (command: string) => {
      if (command === "workspace_touch") return project("a");
      if (command === "session_load") return { ...defaultSession(), activeTabId };
      if (command === "tab_list") return list();
      return [];
    }) as never);
  beforeEach(() => {
    vi.mocked(call).mockReset();
    setWorkspace(null);
  });
  afterEach(async () => {
    await flushSession().catch(() => {});
    setWorkspace(null);
  });

  it("opens on the one used last when the one it was left on is gone", async () => {
    answers(() => [tab("old", 1), tab("newer", 5)], "closed-elsewhere");
    await openWorkspace(project("a"));
    expect(session.activeTabId).toBe("newer");
  });

  it("keeps a tab that was opened while the list was being read", async () => {
    answers(() => [tab("one")], "one");
    await openWorkspace(project("a"));
    const slow = deferred<Tab[]>();
    let reads = 0;
    answers(() => {
      reads += 1;
      return reads === 1 ? slow.promise : [tab("one"), tab("two")];
    }, "one");
    const synced = syncTabs();
    await Promise.resolve();
    setTabs([tab("one"), tab("two")]);
    setSession("activeTabId", "two");
    slow.resolve([tab("one")]);
    await synced;
    expect(tabs.map((t) => t.id)).toEqual(["one", "two"]);
    expect(session.activeTabId).toBe("two");
  });

  it("does not bring back a tab that is just being closed", async () => {
    answers(() => [tab("one"), tab("two")], "one");
    await openWorkspace(project("a"));
    closingTabs.add("two");
    setTabs([tab("one")]);
    await syncTabs();
    expect(tabs.map((t) => t.id)).toEqual(["one"]);
    closingTabs.delete("two");
  });
});
