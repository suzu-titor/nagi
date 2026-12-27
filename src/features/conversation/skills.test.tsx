// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FoundTools } from "../../lib/commands/tools";
import type { AgentProvider, Settings, Workspace } from "../../lib/contracts";
import { AI } from "../../lib/prefs/ai";
import { draft, run } from "./fixtures";

const core = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  found: null as unknown,
  open: null as unknown,
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  on: async () => () => {},
  call: async (name: string, args: Record<string, unknown> = {}) => {
    core.calls.push([name, structuredClone(args)]);
    if (name === "tools_found") return structuredClone(core.found);
    if (name === "thread_open") return structuredClone(core.open);
    if (name === "thread_create") return thread;
    if (name === "thread_list") return [];
    if (name === "queue_list") return { held: false, messages: [] };
    return null;
  },
}));
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollTo = () => {};

const { setSession, setWorkspace, setWorkspaces, setSettings } = await import(
  "../../lib/app-state"
);
const state = await import("./state");
const { BuildComposer } = await import("./BuildComposer");
const { choosePlace } = await import("./place");
const { skillAt } = await import("./skills");

const thread = { id: "a", workspaceId: "w1", title: "A", temporary: false, origin: "build" };
const provider = (id: AgentProvider["id"]): AgentProvider => ({
  ...{ id, name: id, available: true, version: "1", reason: null, readingReason: null },
  ...{ helpersReason: null, asksEdits: true, efforts: [], models: [] },
});
const found = (): FoundTools => ({
  ...{ provider: "claude", servers: [], tellsSkills: true, problem: null, readAt: Date.now() },
  skills: ["pdf", "tide-check", "plan"].map((name) => ({ name, note: "", source: "" })),
  commands: ["compact", "code-review"].map((name) => ({ name, note: "", takes: "" })),
});

let project = 0;
const show = async (runs: unknown[] = []) => {
  core.open = { thread, draft: draft({ mode: "build" }), runs, helpers: [] };
  await state.openThread("a");
  render(() => (
    <BuildComposer
      {...{ pageId: null, onOpenUrl: () => {}, onTrust: () => {} }}
      {...({} as Parameters<typeof BuildComposer>[0])}
    />
  ));
};
const box = () =>
  screen.getByRole("textbox", { name: /What should change|Ask a question/ }) as HTMLTextAreaElement;
const type = (value: string) => {
  box().focus();
  box().value = value;
  box().setSelectionRange(value.length, value.length);
  fireEvent.input(box());
};
const offered = () => screen.queryAllByRole("option").map((o) => o.textContent);
const press = (key: string) => fireEvent.keyDown(box(), { key });

beforeEach(async () => {
  core.calls.length = 0;
  core.found = [found()];
  // What is known counts for one project, so each test has its own.
  const here = { id: `w${++project}`, name: "Tides", path: "C:/t", trusted: true } as Workspace;
  setWorkspaces([here]);
  setWorkspace(here);
  setSession({ layout: "build", aside: [] });
  setSession("talks", "build", { provider: null, model: null, effort: null });
  setSettings({ ai: AI } as Settings);
  state.setProviders([provider("claude"), provider("codex"), provider("grok")]);
});
afterEach(cleanup);

it("tells a skill from an amount and from the middle of a word", () => {
  const at = (text: string) => skillAt(text, text.length);
  expect(at("Use $tide-c")).toEqual({ start: 4, query: "tide-c" });
  expect(at("$")).toEqual({ start: 0, query: "" });
  for (const text of ["for $20", "a$b", "$pdf now", "$$"]) expect(at(text)).toBeNull();
});

describe("the message box", () => {
  it("offers the skills of who builds, and marks the one that was taken", async () => {
    await show();
    type("Use $");
    await waitFor(() => expect(offered()).toEqual(["pdf", "plan", "tide-check"]));
    type("Use $ch");
    expect(offered()).toEqual(["tide-check"]);
    press("Enter");
    expect(box().value).toBe("Use $tide-check ");
    expect(document.querySelector("[data-named]")?.textContent).toBe("$tide-check");
    expect(core.calls.filter(([n]) => n === "tools_found")).toHaveLength(1);
  });

  it("offers the skills also when the agent becomes known after the $", async () => {
    state.setProviders([]);
    await show();
    type("Use $tide");
    expect(offered()).toEqual([]);
    state.setProviders([provider("claude")]);
    await waitFor(() => expect(offered()[0]).toContain("tide-check"));
    expect(core.calls.filter(([name]) => name === "tools_found")).toHaveLength(1);
  });

  it("puts a command of the agent at the start of the message", async () => {
    await show();
    type("Look closely /code");
    await waitFor(() => expect(offered()).toEqual(["/code-review"]));
    press("Enter");
    expect(box().value).toBe("/code-review Look closely ");
    expect(document.querySelector("[data-named]")?.textContent).toBe("/code-review");
    // Nagi's own plan stays what it is, and there is nothing to sum up yet.
    type("/plan");
    expect(offered()).toHaveLength(1);
    type("/comp");
    expect(offered()).toEqual([]);
  });

  it("offers to sum up once something was said", async () => {
    const said = { mode: "build", state: "done", threadId: "a", provider: "claude" } as const;
    await show([run("r1", { ...said, build: { place: { kind: "project" } } as never })]);
    type("/comp");
    await waitFor(() => expect(offered()).toEqual(["/compact"]));
  });

  it("asks nobody for a build in Nagi's copy, or for a question", async () => {
    await show();
    choosePlace("copy");
    type("$");
    state.patchDraft({ mode: "ask", place: null });
    type("/co");
    expect(core.calls.some(([n]) => n === "tools_found")).toBe(false);
    expect(offered()).toEqual([]);
  });
});

describe("the speed", () => {
  const quick = { note: "2x speed", usual: true };
  const codex = () => ({
    ...provider("codex"),
    models: [
      { id: "q", name: "Quick", efforts: [], fast: quick },
      { id: "s", name: "Slow", efforts: [] },
    ],
  });
  it("is offered only where the model has it, and starts as Codex is set up", async () => {
    await show();
    state.patchDraft({ mode: "build", text: "" });
    state.setProviders([codex()]);
    state.choose({ provider: "codex", model: "s" });
    expect(state.chosenFast()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Model: / }));
    expect(screen.queryByRole("switch")).toBeNull();
    state.choose({ model: "q" });
    const fast = screen.getByRole("switch", { name: /Fast/ }) as HTMLInputElement;
    expect(fast.checked).toBe(true);
    fireEvent.click(fast);
    expect(screen.queryByRole("button", { name: /fast$/ })).toBeNull();
    type("Go");
    await state.send();
    const sent = core.calls.find(([n]) => n === "agent_start")?.[1];
    expect(sent).toMatchObject({ model: "q", fast: false });
    state.patchDraft({ mode: "ask" });
    expect(state.chosenFast()).toBeNull();
  });
});
