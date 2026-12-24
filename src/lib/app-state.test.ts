import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionState, Workspace } from "./contracts";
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
  flushSession,
  openWorkspace,
  session,
  setSession,
  setWorkspace,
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
