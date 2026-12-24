// @vitest-environment jsdom

import { render } from "@solidjs/testing-library";
import { reconcile } from "solid-js/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentRun, Workspace } from "../../lib/contracts";
import { defaultSession } from "../../lib/session";

const listeners = new Map<string, (payload: AgentEvent) => void>();

vi.mock("../../lib/ipc", () => ({
  call: vi.fn(),
  on: vi.fn(async (event: string, handler: (payload: AgentEvent) => void) => {
    listeners.set(event, handler);
    return () => listeners.delete(event);
  }),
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

import { setSession, setWorkspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { AgentPane } from "./AgentPane";
import { showRuns } from "./agent-state";

HTMLElement.prototype.scrollTo = () => {};

const project: Workspace = {
  id: "w1",
  name: "Project",
  path: "/project",
  trusted: true,
  createdAt: 1,
  lastOpenedAt: 1,
};

const run = (partial: Partial<AgentRun> = {}): AgentRun => ({
  id: "r1",
  workspaceId: "w1",
  provider: "claude",
  prompt: "add a button",
  state: "running",
  message: null,
  transcript: [],
  questions: [],
  seq: 0,
  review: "open",
  startedAt: 1,
  ...partial,
});

describe("AgentPane", () => {
  beforeEach(() => {
    listeners.clear();
    showRuns([]);
    vi.mocked(call).mockReset();
    setWorkspace(project);
    setSession(
      reconcile({
        ...defaultSession(),
        composer: { text: "add a button", attachments: [], detachedRunId: null },
      }),
    );
  });

  it("shows streamed text that arrives before the run list reloads", async () => {
    let listed: AgentRun[] = [];
    vi.mocked(call).mockImplementation(async (command) => {
      if (command === "agent_providers") {
        return [{ id: "claude", name: "Claude Code", available: true, version: "1", reason: null }];
      }
      if (command === "agent_runs") return listed;
      if (command === "agent_start") {
        listed = [run()];
        listeners.get("agent:event")?.({
          runId: "r1",
          at: 2,
          kind: "text",
          seq: 1,
          text: "Working on it",
        });
        return "r1";
      }
      return null;
    });

    const view = render(() => <AgentPane onOpenUrl={() => {}} />);
    const send = await view.findByRole("button", { name: "Send" });
    await vi.waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    send.click();
    expect(await view.findByText("Working on it")).toBeTruthy();
  });

  it("keeps a permission question on screen if answering it fails", async () => {
    vi.mocked(call).mockImplementation(async (command) => {
      if (command === "agent_providers") {
        return [{ id: "claude", name: "Claude Code", available: true, version: "1", reason: null }];
      }
      if (command === "agent_runs") {
        return [
          run({
            state: "waiting",
            questions: [{ requestId: "q1", name: "Bash", detail: "npm test" }],
          }),
        ];
      }
      if (command === "agent_respond") throw new Error("The core did not answer.");
      return null;
    });

    const view = render(() => <AgentPane onOpenUrl={() => {}} />);
    expect(await view.findByRole("button", { name: "Allow once" })).toBeTruthy();
    view.getByRole("button", { name: "Allow once" }).click();
    await vi.waitFor(() =>
      expect(call).toHaveBeenCalledWith("agent_respond", {
        runId: "r1",
        requestId: "q1",
        allow: true,
      }),
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(view.queryByRole("button", { name: "Allow once" })).toBeTruthy();
  });
});
