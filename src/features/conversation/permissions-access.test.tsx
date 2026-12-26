// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentApproval, AgentProvider, ThreadContent, Workspace } from "../../lib/contracts";
import { draft, run } from "./fixtures";

const core = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  threads: new Map<string, unknown>(),
  hold: null as Promise<void> | null,
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  on: async () => () => {},
  call: async (name: string, args: Record<string, unknown>) => {
    core.calls.push([name, structuredClone(args)]);
    if (name === "thread_open") return structuredClone(core.threads.get(args.threadId as string));
    if (name === "thread_list") return [];
    if (name === "agent_respond") await core.hold;
    return null;
  },
}));

const { setWorkspace } = await import("../../lib/app-state");
const state = await import("./state");
const { Permissions } = await import("./Permissions");

const thread = (id: string) => ({
  id,
  workspaceId: "w1",
  title: id,
  temporary: false,
  origin: null,
  parentThreadId: null,
  parentRunId: null,
  createdAt: 1,
  updatedAt: 1,
});
const open = async (id: string, patch: Partial<ThreadContent>) => {
  core.threads.set(id, { thread: thread(id), draft: draft(), runs: [], helpers: [], ...patch });
  await state.openThread(id);
};
const provider = (id: AgentProvider["id"]): AgentProvider => ({
  id,
  name: id,
  available: true,
  version: "1",
  reason: null,
  readingReason: null,
  helpersReason: null,
  asksEdits: true,
  efforts: [],
  models: [],
});
const ask = (requestId: string, detail: string, askedAt = 1): AgentApproval => ({
  requestId,
  name: "Bash",
  detail,
  answer: null,
  said: null,
  askedAt,
});
const sent = (name: string) => core.calls.filter(([n]) => n === name).map(([, args]) => args);
const allow = () => screen.getAllByRole("button", { name: "Allow once" }) as HTMLButtonElement[];

beforeEach(async () => {
  core.threads.clear();
  core.hold = null;
  setWorkspace({ id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace);
  state.setProviders([provider("claude")]);
  await state.newThread();
  core.calls.length = 0;
});
afterEach(cleanup);

describe("a permission request", () => {
  it("keeps Allow and Don't allow under a long command, and says how long it is", async () => {
    const detail = Array.from({ length: 12 }, (_, i) => `echo line ${i + 1}`).join("\n");
    await open("a", {
      runs: [run("r1", { threadId: "a", state: "waiting", approvals: [ask("q", detail)] })],
    });
    render(() => <Permissions />);
    const card = screen.getByRole("group", { name: "This conversation asks" });
    expect(card.querySelector("pre")?.textContent).toBe(detail);
    expect(screen.getByText("12 lines. Scroll to read all of them.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Don't allow" })).toBeTruthy();
    const buttons = card.querySelector(".cv-actions");
    expect(card.querySelector("pre")?.nextElementSibling?.nextElementSibling).toBe(buttons);
  });

  it("sends one answer even if Allow is pressed twice while the first is still going", async () => {
    let release = () => {};
    core.hold = new Promise<void>((done) => {
      release = done;
    });
    await open("a", {
      runs: [run("r1", { threadId: "a", state: "waiting", approvals: [ask("q", "ls")] })],
    });
    render(() => <Permissions />);
    await waitFor(() => expect(allow()[0]?.disabled).toBe(false));
    fireEvent.click(allow()[0] as HTMLElement);
    fireEvent.click(allow()[0] as HTMLElement);
    expect(sent("agent_respond")).toEqual([{ runId: "r1", requestId: "q", allow: true }]);
    release();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull());
  });

  it("refuses when Don't allow is chosen", async () => {
    await open("a", {
      runs: [run("r1", { threadId: "a", state: "waiting", approvals: [ask("q", "rm -rf /")] })],
    });
    render(() => <Permissions />);
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Don't allow" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));
    await waitFor(() =>
      expect(sent("agent_respond")).toEqual([{ runId: "r1", requestId: "q", allow: false }]),
    );
  });

  it("names a helper that is waiting, and leaves that request behind with the conversation", async () => {
    const helper = {
      thread: { ...thread("h1"), title: "Write tests", parentThreadId: "a", parentRunId: "r1" },
      runs: [
        run("hr", {
          threadId: "h1",
          state: "waiting",
          approvals: [ask("hq", "pnpm test")],
        }),
      ],
    };
    await open("a", { runs: [run("r1", { threadId: "a" })], helpers: [helper] });
    render(() => <Permissions />);
    expect(screen.getByRole("group", { name: "Write tests asks" })).toBeTruthy();
    expect(screen.getByText("pnpm test")).toBeTruthy();
    await open("b", { runs: [] });
    expect(screen.queryByRole("group", { name: "Write tests asks" })).toBeNull();
    expect(screen.queryByText("pnpm test")).toBeNull();
  });
});
