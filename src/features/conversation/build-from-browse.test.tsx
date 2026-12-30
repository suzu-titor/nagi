// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProvider, Workspace } from "../../lib/contracts";
import { MenuHost } from "../../ui";

const core = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  refuse: false,
}));
vi.mock("../../lib/ipc", async (original) => {
  const real = await original<typeof import("../../lib/ipc")>();
  return {
    ...real,
    on: async () => () => {},
    call: async (name: string, args: Record<string, unknown> = {}) => {
      core.calls.push([name, JSON.parse(JSON.stringify(args))]);
      if (name === "t3_here") return true;
      if (name === "t3_status" || name === "t3_ensure") return { state: "ready", message: null };
      if (name === "t3_start") {
        if (core.refuse) throw new real.AppError("unavailable", "Build did not start.");
        return "t3-1";
      }
      if (name === "thread_create") return { id: "made", workspaceId: args.workspaceId, title: "" };
      return name === "thread_list" || name === "workspace_list" ? [] : null;
    },
  };
});
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const { setSettings, setWorkspace, setWorkspaces } = await import("../../lib/app-state");
const { SETTINGS } = await import("../../lib/settings");
const state = await import("./state");
const { askWhetherHere } = await import("../t3");
const { Composer } = await import("./Composer");

vi.setConfig({ testTimeout: 20_000 });

const models = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `m${i}`, name: `Model ${i}`, efforts: [] }));
const provider = (id: AgentProvider["id"], patch: Partial<AgentProvider> = {}): AgentProvider => ({
  ...{ id, name: id[0]?.toUpperCase() + id.slice(1), available: true, version: "1", reason: null },
  ...{ readingReason: null, helpersReason: null, asksEdits: true, efforts: [], models: [] },
  ...patch,
});
const claude = provider("claude");
const gemini = provider("gemini", {
  ...{ readingReason: "It is only used to build.", models: models(2) },
});
const codex = provider("codex", { readingReason: "It is only used to build.", models: models(9) });

const show = () =>
  render(() => (
    <>
      <Composer compact pageId={null} onOpenUrl={() => {}} onTrust={() => {}} />
      <MenuHost />
    </>
  ));
const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const starts = () => core.calls.filter(([n]) => n === "t3_start").map(([, args]) => args);
const write = (text: string) => fireEvent.input(box(), { target: { value: text } });
const pick = async (row: string | RegExp) => {
  fireEvent.click(document.querySelector(".cv-provider") as HTMLButtonElement);
  fireEvent.click(await screen.findByRole("menuitemradio", { name: row }));
};

beforeEach(async () => {
  core.calls.length = 0;
  core.refuse = false;
  const here = { id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace;
  setWorkspace(here);
  setWorkspaces([here]);
  state.setProviders([claude, codex, gemini]);
  await askWhetherHere();
  await state.newThread();
});
afterEach(cleanup);

describe("Build beside Ask, in Browse", () => {
  it("starts a conversation in the new Build, with whoever was picked for it", async () => {
    show();
    fireEvent.click(screen.getByRole("radio", { name: "Build" }));
    write("Write a page that says hello");
    expect(screen.getByText("Send starts a build")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Permissions/ })).toBeNull();
    await pick("Model 1");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(starts()).toHaveLength(1));
    expect(JSON.stringify(starts()[0])).toContain('"provider":"antigravity","model":"m1"');
    expect(JSON.stringify(starts()[0])).toContain('"permissions":"edits"');
    // Never the earlier Build, which works in a copy.
    expect(core.calls.some(([name]) => name === "agent_start")).toBe(false);
    // The next question here is not left with one that can only build.
    await waitFor(() => expect(state.draft().mode).toBe("ask"));
    expect(state.chosenProvider()?.id).toBe("claude");
  });

  it("gives everything back when it can't start", async () => {
    core.refuse = true;
    show();
    fireEvent.click(screen.getByRole("radio", { name: "Build" }));
    write("Write a page that says hello");
    await pick("Model 1");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(starts()).toHaveLength(1));
    await screen.findByText(/Build did not start/);
    expect(box().value).toBe("Write a page that says hello");
    expect(state.draft().mode).toBe("build");
    expect(state.chosenProvider()?.id).toBe("gemini");
  });

  it("asks about everything when the person wants that", async () => {
    const strict = { ...SETTINGS, ai: { ...SETTINGS.ai, approvals: "all" as const } };
    setSettings(strict);
    show();
    fireEvent.click(screen.getByRole("radio", { name: "Build" }));
    write("Write a page that says hello");
    expect(screen.getByText("Asks before it changes a file or runs a command.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(starts()).toHaveLength(1));
    expect(JSON.stringify(starts()[0])).toContain('"permissions":"ask"');
    setSettings(null);
  });

  it("puts a message that did not go before what was written since, also out of sight", async () => {
    const sent = JSON.parse(JSON.stringify({ ...state.draft(), text: "Build a clock" }));
    show();
    write("And a calendar");
    await waitFor(() => expect(core.calls.some(([n]) => n === "thread_create")).toBe(true));
    await state.flushDraft();
    await state.newThread();
    state.returnMessage("made", sent);
    await state.flushDraft();
    const saved = core.calls.filter(([n]) => n === "thread_save_draft").at(-1)?.[1];
    expect(saved).toMatchObject({
      threadId: "made",
      draft: { text: "Build a clock\nAnd a calendar" },
    });
  });

  it("goes back to a question when the person wants one", () => {
    show();
    fireEvent.click(screen.getByRole("radio", { name: "Build" }));
    write("Write a page that says hello");
    fireEvent.click(screen.getByRole("button", { name: "Just ask instead" }));
    expect(state.draft().mode).toBe("ask");
    expect(box().value).toBe("Write a page that says hello");
  });

  it("keeps every assistant in sight, however many models one has", async () => {
    show();
    fireEvent.click(screen.getByRole("radio", { name: "Build" }));
    fireEvent.click(document.querySelector(".cv-provider") as HTMLButtonElement);
    const menu = await screen.findByRole("menu", { name: "Provider" });
    expect(within(menu).queryByText("Model 8")).toBeNull();
    expect(within(menu).getByText("Another model")).toBeTruthy();
    expect(within(menu).getByText("Gemini")).toBeTruthy();
    expect(within(menu).getAllByRole("menuitemradio").length).toBeLessThan(8);
  });
});
