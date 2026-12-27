// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { beforeEach, expect, it, vi } from "vitest";
import type { AgentProvider, AgentRun, ThreadContent, Workspace } from "../../lib/contracts";
import { MenuHost } from "../../ui";
import { draft, run } from "../conversation/fixtures";

const core = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  threads: new Map<string, unknown>(),
  sides: [] as { id: string; title: string }[],
  hears: new Map<string, ((e: unknown) => void)[]>(),
  refuses: "",
}));
vi.mock("../../lib/ipc", async (original) => {
  const real = await original<typeof import("../../lib/ipc")>();
  return {
    ...real,
    on: async (name: string, hear: (e: unknown) => void) => {
      core.hears.set(name, [...(core.hears.get(name) ?? []), hear]);
      return () => {};
    },
    call: async (name: string, args: Record<string, unknown> = {}) => {
      core.calls.push([name, structuredClone(args)]);
      if (core.refuses === name) throw new real.AppError("invalid", "It was refused.");
      if (name === "thread_open") return structuredClone(core.threads.get(args.threadId as string));
      if (name === "thread_list") return [];
      if (name === "side_list") return structuredClone(core.sides);
      if (name === "side_create") {
        core.sides = [{ ...thread, id: "s1", title: "New conversation" }, ...core.sides];
        core.threads.set("s1", content("s1", []));
        return structuredClone(core.sides[0]);
      }
      if (name === "ask_start") return "r9";
      return null;
    },
  };
});
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollTo = () => {};

const thread = { id: "main", workspaceId: "w1", title: "Tides", temporary: false, origin: "build" };
const content = (id: string, runs: AgentRun[]) =>
  ({
    ...{ thread: { ...thread, id }, draft: draft(), runs, helpers: [] },
  }) as unknown as ThreadContent;

const { setWorkspace, setWorkspaces } = await import("../../lib/app-state");
const state = await import("../conversation/state");
const { SideChat } = await import("./SideChat");
const { openSide } = await import("./open");
const { mainAsItIs, quote } = await import("./about");

const provider = (id: AgentProvider["id"], readingReason: string | null = null): AgentProvider => ({
  ...{ id, name: id === "claude" ? "Claude Code" : "Codex", available: true, version: "1" },
  ...{ reason: null, readingReason, helpersReason: null, asksEdits: true, efforts: [], models: [] },
});
const building = (by: AgentProvider["id"] = "claude") =>
  run("b1", {
    ...{ threadId: "main", mode: "build", provider: by, state: "running", text: "Clamp heights" },
    transcript: [
      {
        ...{ kind: "step", id: "s", parent: null, what: "edit", name: "Edit", state: "done" },
        ...{ detail: "src/math.ts", output: null, cut: false, exitCode: null, files: [] },
        ...{ startedAt: 1, endedAt: 2 },
      },
      { kind: "text", text: "Half way there." },
    ],
  });
let opened = 0;
const open = async (runs: AgentRun[]) => {
  // Another conversation each time, so nothing of the test before is known of it.
  opened += 1;
  const id = `main-${opened}`;
  core.threads.set(id, content(id, runs));
  await state.openThread(id);
  core.calls.length = 0;
  render(() => (
    <>
      <SideChat onOpenUrl={() => {}} />
      <MenuHost />
    </>
  ));
  return id;
};
const box = () => screen.getByRole("textbox", { name: "Ask in the side chat" });
const ask = (text: string) => {
  fireEvent.input(box(), { target: { value: text } });
  fireEvent.keyDown(box(), { key: "Enter" });
};
const sent = (name: string) => core.calls.filter(([n]) => n === name).map(([, args]) => args);
const tell = (e: object) => {
  for (const hear of core.hears.get("agent:event") ?? []) hear(e);
};

beforeEach(() => {
  cleanup();
  core.threads.clear();
  core.sides = [];
  core.refuses = "";
  const here = { id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace;
  setWorkspaces([here]);
  setWorkspace(here);
  state.setProviders([provider("codex", "Codex can't only answer."), provider("claude")]);
});

it("asks beside a build that is at work, and tells what was done there so far", async () => {
  const main = await open([building()]);
  ask("Why there?");
  await waitFor(() => expect(sent("ask_start")).toHaveLength(1));
  const [asked] = sent("ask_start");
  expect(asked).toMatchObject({ threadId: "s1", provider: "claude", text: "Why there?" });
  const { prompt } = asked as { prompt: string };
  for (const known of ["Clamp heights", "src/math.ts", "Half way there.", "still being worked on"])
    expect(prompt).toContain(known);
  expect(sent("side_create")).toEqual([{ threadId: main }]);
  // The conversation beside it is not touched.
  expect(sent("agent_start")).toEqual([]);
  expect(state.draft().text).toBe("");
  await waitFor(() => expect((box() as HTMLTextAreaElement).value).toBe(""));
});

it("shows the answer as it comes, and can be stopped", async () => {
  await open([building()]);
  const answer = run("r9", { threadId: "s1", state: "running", transcript: [], text: "Why?" });
  ask("Why?");
  await waitFor(() => expect(sent("ask_start")).toHaveLength(1));
  core.threads.set("s1", content("s1", [answer]));
  tell({ runId: "x", threadId: "s1", at: 1, seq: 1, kind: "state", state: "done", message: null });
  const stop = await screen.findByRole("button", { name: "Stop" });
  tell({ runId: "r9", threadId: "s1", at: 1, seq: 1, kind: "text", text: "Because of storms." });
  await screen.findByText("Because of storms.");
  fireEvent.click(stop);
  await waitFor(() => expect(sent("agent_cancel")).toEqual([{ runId: "r9" }]));
});

it("says so when someone else would get the conversation", async () => {
  await open([building("codex")]);
  expect(await screen.findByText(/Claude Code has not seen all of this/)).toBeTruthy();
  fireEvent.input(box(), { target: { value: "Why?" } });
  expect(screen.getByRole("button", { name: "Send to Claude Code" })).toBeTruthy();
});

it("keeps the question when it could not be sent", async () => {
  await open([building()]);
  core.refuses = "ask_start";
  ask("Why?");
  expect((await screen.findByRole("alert")).textContent).toBe("It was refused.");
  expect((box() as HTMLTextAreaElement).value).toBe("Why?");
});

it("puts a passage in the box, and what was said here into the next message", async () => {
  await open([building()]);
  openSide("Half way\nthere.");
  await waitFor(() =>
    expect((box() as HTMLTextAreaElement).value).toBe("> Half way\n> there.\n\n"),
  );
  cleanup();
  const said = run("r1", { threadId: "s0", text: "Why?" });
  core.sides = [{ ...thread, id: "s0", title: "Why?" }];
  core.threads.set("s0", content("s0", [said]));
  await open([building()]);
  fireEvent.click(await screen.findByRole("button", { name: "Add to message" }));
  expect(state.draft().attachments).toMatchObject([{ kind: "note", id: "thread:s0" }]);
});

it("is only there once there is something to ask about", async () => {
  await open([]);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByText(/Send a first message there/)).toBeTruthy();
});

it("quotes a passage under what is written already, and keeps to a length", () => {
  expect(quote("See", " a\n\n\n\nb ")).toBe("See\n\n> a\n>\n> b\n\n");
  expect(quote("", "x".repeat(9_000)).length).toBeLessThan(4_020);
  const long = run("l", { transcript: [{ kind: "text", text: `${"y".repeat(40_000)} end` }] });
  const note = mainAsItIs(content("main", [long]));
  expect(note.kind === "note" && note.content.length).toBeLessThan(24_010);
  expect(note.kind === "note" && note.content.startsWith("[…]")).toBe(true);
});
