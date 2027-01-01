// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProvider, ThreadContent, Workspace } from "../../lib/contracts";
import { draft, page, run } from "./fixtures";

const core = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  discovery: undefined as Promise<AgentProvider[]> | undefined,
  threads: new Map<string, unknown>(),
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  on: async () => () => {},
  call: async (name: string, args: Record<string, unknown>) => {
    core.calls.push([name, structuredClone(args)]);
    if (name === "agent_providers") return core.discovery;
    if (name === "thread_open") return structuredClone(core.threads.get(args.threadId as string));
    if (name === "thread_list") return [];
    if (name === "run_rules") return "Nagi's rules.";
    return null;
  },
}));
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const { setWorkspace } = await import("../../lib/app-state");
const state = await import("./state");
const { Composer } = await import("./Composer");

const thread = { id: "a", workspaceId: "w1", title: "A", temporary: false };
const open = async (patch: Partial<ThreadContent> = {}) => {
  core.threads.set("a", { thread, draft: draft(), runs: [], helpers: [], ...patch });
  await state.openThread("a");
};
const provider = (id: AgentProvider["id"], patch: Partial<AgentProvider> = {}): AgentProvider => ({
  id,
  name: id === "claude" ? "Claude Code" : "Codex",
  available: true,
  version: "1",
  reason: null,
  readingReason: null,
  helpersReason: null,
  asksEdits: true,
  efforts: [],
  models: [],
  ...patch,
});
const surface = { compact: false, pageId: null, onOpenUrl: () => {}, onTrust: vi.fn() };
const sent = (name: string) => core.calls.filter(([n]) => n === name).map(([, args]) => args);
const show = () => render(() => <Composer {...surface} />);

beforeEach(async () => {
  core.threads.clear();
  surface.onTrust.mockReset();
  setWorkspace({ id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace);
  state.setProviders([provider("claude"), provider("codex")]);
  await state.newThread();
  core.calls.length = 0;
});
afterEach(cleanup);

it("shares discovery and keeps a cancelled question in its draft", async () => {
  await open({ draft: draft({ mode: "ask", text: "How deep?" }) });
  state.setProviders(null);
  let finish!: (found: AgentProvider[]) => void;
  core.discovery = new Promise((done) => {
    finish = done;
  });
  const atStart = state.loadProviders();
  show();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  fireEvent.click(await screen.findByRole("button", { name: "Don’t send" }));
  finish([provider("claude")]);
  await atStart;
  expect(sent("agent_providers")).toHaveLength(1);
  expect(sent("agent_start")).toHaveLength(0);
  expect(state.draft().text).toBe("How deep?");
});

describe("what will be sent", () => {
  it("shows the same text Send would use, including a page that goes along", async () => {
    await open({
      draft: draft({ text: "Summarize this page", attachments: [page("S1", ["The sill dries."])] }),
    });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Show exactly what will be sent" }));
    await screen.findByText("Nagi's rules.");
    const shown = document.querySelector(".cv-detail pre:last-of-type")?.textContent ?? "";
    expect(shown).toBe(state.turn().prompt);
    expect(shown).toContain("Summarize this page");
    expect(shown).toContain("[S1.p1] The sill dries.");
    fireEvent.click(screen.getByRole("button", { name: "Leave out Page S1" }));
    expect(state.turn().prompt).not.toContain("The sill dries.");
    expect(document.body.textContent).not.toContain("[S1.p1] The sill dries.");
  });

  it("keeps what was sent before as one small sign, which opens", async () => {
    const read = run("r1", { text: "What is a sill?", context: [page("S1", ["The sill dries."])] });
    await open({
      draft: draft({ mode: "ask", text: "How deep?", attachments: [page("S2", ["Deep."])] }),
      runs: [read],
    });
    show();
    const goes = screen.getByRole("list", { name: "Goes with this message" });
    expect(goes.textContent).toContain("1 message, 1 source");
    // What was just added has its name right away.
    expect(screen.getByRole("button", { name: "Leave out Page S2" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Leave out Page S1" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Context/ }));
    expect(screen.getByRole("button", { name: "Leave out Page S1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Leave out 1 earlier message" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Leave all out" }));
    expect(screen.queryByRole("button", { name: /^Context/ })).toBeNull();
    expect(state.turn().prompt).not.toContain("The sill dries.");
    expect(state.turn().prompt).toContain("Deep.");
  });

  it("does not ask Codex for Nagi's own instructions", async () => {
    await open({ draft: draft({ text: "Why?", provider: "codex" }) });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Show exactly what will be sent" }));
    expect(screen.getByText("Why?")).toBeTruthy();
    expect(sent("run_rules")).toEqual([]);
    expect(screen.queryByText("Nagi's rules.")).toBeNull();
  });
});

describe("what a build may do", () => {
  it.each([
    ["claude", "Commands you allow still run with your own rights."],
    ["codex", "without asking you first."],
  ] as const)("says before sending how %s runs commands", async (id, words) => {
    await open({ draft: draft({ text: "Fix it", mode: "build", provider: id }) });
    show();
    expect(screen.getByText(words, { exact: false })).toBeTruthy();
  });
});

it("offers earlier reading to a build, and sends it only once chosen", async () => {
  const read = run("r1", { text: "What is a sill?", context: [page("S1", ["The sill dries."])] });
  await open({ draft: draft({ text: "Fix it", mode: "build" }), runs: [read] });
  show();
  const choice = screen.getByRole("checkbox", { name: "Also send earlier questions and pages" });
  expect(state.turn().prompt).not.toContain("The sill dries.");
  fireEvent.click(choice);
  expect(state.turn().prompt).toContain("The sill dries.");
});

describe("stopping a reply", () => {
  it("does not take Stop from the rest of a double click, then stops that run", async () => {
    await open({ runs: [run("r1", { threadId: "a", state: "running" })] });
    show();
    const stop = () => screen.getByRole("button", { name: "Stop" }) as HTMLButtonElement;
    expect(stop().disabled).toBe(true);
    fireEvent.click(stop());
    expect(sent("agent_cancel")).toEqual([]);
    await waitFor(() => expect(stop().disabled).toBe(false));
    fireEvent.click(stop());
    expect(sent("agent_cancel")).toEqual([{ runId: "r1" }]);
  });
});

describe("building", () => {
  it("asks to trust the project before a change can be sent", async () => {
    setWorkspace({ id: "w1", name: "Tides", path: "C:/t", trusted: false } as Workspace);
    await open({ draft: draft({ mode: "build", text: "Add a button" }) });
    show();
    expect(screen.getByText(/Trust the project first/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Review and trust…" }));
    expect(surface.onTrust).toHaveBeenCalledOnce();
    expect(sent("agent_start")).toEqual([]);
  });

  it("does not offer helpers when the provider cannot hand work over", async () => {
    state.setProviders([provider("claude", { helpersReason: "Helpers are not ready." })]);
    await open({ draft: draft({ mode: "build", text: "Add a button", helpers: true }) });
    show();
    expect(screen.getByRole("textbox", { name: "What should change?" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Can hand work to helpers" })).toBeNull();
  });
});
