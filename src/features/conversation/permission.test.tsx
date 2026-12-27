// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProvider, AgentRun, ThreadContent, Workspace } from "../../lib/contracts";
import { AI, normalizeAi } from "../../lib/prefs/ai";
import { draft, run } from "./fixtures";

const core = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  thread: null as unknown,
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  on: async () => () => {},
  call: async (name: string, args: Record<string, unknown>) => {
    core.calls.push([name, args]);
    if (name === "thread_open") return structuredClone(core.thread);
    if (name === "agent_start") return "new-run";
    return name === "thread_list" ? [] : null;
  },
}));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);
const { setSettings, setWorkspace } = await import("../../lib/app-state");
const state = await import("./state");
const { PermissionPicker } = await import("./PermissionPicker");
const { placeNow } = await import("./place");
const { setProjectDefaults } = await import("./project-defaults");

const provider = (id: AgentProvider["id"], asksEdits = true): AgentProvider => ({
  ...{ id, name: id, available: true, version: "1", reason: null, readingReason: null },
  ...{ helpersReason: null, asksEdits, efforts: [], models: [] },
});
const sent = (name: string) => core.calls.filter(([n]) => n === name).map(([, args]) => args);
let opened = 0;
async function open(patch: { draft?: object; runs?: AgentRun[] } = {}) {
  opened += 1;
  const id = `thread-${opened}`;
  core.thread = {
    thread: { id, workspaceId: "w1", title: "A", temporary: false, origin: "build" },
    ...{ copiedFrom: null, broughtFrom: null, helpers: [], runs: patch.runs ?? [] },
    draft: draft({ mode: "build", text: "Go", provider: "claude", ...patch.draft }),
  } as unknown as ThreadContent;
  await state.openThread(id);
  core.calls.length = 0;
}
const button = () => screen.queryByRole("button", { name: /^Permissions/ });

beforeEach(() => {
  setSettings({ ai: { ...AI } } as never);
  setWorkspace({ id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace);
  state.setProviders([provider("claude"), provider("codex", false)]);
});
afterEach(cleanup);

describe("what a build may do", () => {
  it("follows the settings until it is chosen, and then goes with the message", async () => {
    await open();
    render(() => <PermissionPicker />);
    expect(button()?.getAttribute("aria-label")).toBe("Permissions: Ask before commands");
    setSettings({ ai: { ...AI, approvals: "all" } } as never);
    expect(button()?.getAttribute("aria-label")).toBe("Permissions: Ask for everything");
    fireEvent.click(button() as HTMLElement);
    fireEvent.click(screen.getByRole("radio", { name: "Full autopilot" }));
    expect(screen.getByText(/Commands run with your own rights/)).toBeTruthy();
    expect(sent("agent_permission")).toEqual([]);
    await state.send();
    expect(sent("agent_start")[0]).toMatchObject({ permission: "auto" });
  });

  it("follows what the project itself says before the general settings", async () => {
    setProjectDefaults({
      w1: {
        ...{ defaultPermission: "all", defaultPlace: "copy" },
        ...{ defaultProvider: "codex", defaultModel: null },
      },
      other: { defaultPermission: "auto" },
    });
    await open({ draft: { provider: null } });
    expect(state.permission()).toBe("all");
    expect(placeNow()).toEqual({ kind: "copy" });
    expect(state.chosenProvider()?.id).toBe("codex");
    // What is chosen for one conversation still counts more.
    await open({ draft: { permission: "edits", place: { kind: "project" } } });
    expect([state.permission(), placeNow().kind]).toEqual(["edits", "project"]);
    expect(state.chosenProvider()?.id).toBe("claude");
    setProjectDefaults({});
  });

  it("reaches a build at work, and shows what that one has", async () => {
    const works = run("r1", { mode: "build", state: "running", permission: "auto", endedAt: null });
    await open({ runs: [works] });
    render(() => <PermissionPicker />);
    expect(button()?.getAttribute("aria-label")).toBe("Permissions: Full autopilot");
    fireEvent.click(button() as HTMLElement);
    fireEvent.click(screen.getByRole("radio", { name: "Ask for everything" }));
    await waitFor(() =>
      expect(sent("agent_permission")).toEqual([{ runId: "r1", permission: "all" }]),
    );
  });

  it("is not offered for questions, nor for an agent that never asks", async () => {
    await open({ draft: { mode: "ask" } });
    render(() => <PermissionPicker />);
    expect(button()).toBeNull();
    await open({ draft: { provider: "codex" } });
    expect(button()).toBeNull();
    // It can't keep this one, so the way out of it stays.
    await open({ draft: { provider: "codex", permission: "all" } });
    expect(button()).toBeTruthy();
  });

  it("knows no limit for helpers unless one is set", () => {
    expect(normalizeAi({}).helpersAtOnce).toBe(0);
    expect(normalizeAi({ helpersAtOnce: 12 }).helpersAtOnce).toBe(12);
    expect(normalizeAi({ approvals: "auto" }).approvals).toBe("auto");
    expect(normalizeAi({ approvals: "everything" }).approvals).toBe("edits");
    setSettings({ ai: { ...AI } } as never);
    expect(state.helperLimits().at(-1)).toBe(Number.POSITIVE_INFINITY);
    setSettings({ ai: { ...AI, helpersAtOnce: 3 } } as never);
    expect(state.helperLimits()).toEqual([1, 2, 3]);
  });
});
