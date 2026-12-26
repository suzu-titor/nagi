// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProposal, ThreadContent, Workspace } from "../../lib/contracts";
import { draft, run } from "./fixtures";

const core = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  threads: new Map<string, unknown>(),
  proposal: null as AgentProposal | null,
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  on: async () => () => {},
  call: async (name: string, args: Record<string, unknown>) => {
    core.calls.push([name, structuredClone(args)]);
    if (name === "thread_open") return structuredClone(core.threads.get(args.threadId as string));
    if (name === "thread_list") return [];
    if (name === "agent_proposal") return structuredClone(core.proposal);
    return null;
  },
}));

const { setWorkspace } = await import("../../lib/app-state");
const state = await import("./state");
const { Proposal } = await import("./Proposal");

const fileDiff = (path: string) =>
  [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");

const proposal = (files: AgentProposal["files"]): AgentProposal => ({
  runId: "r1",
  files,
  diff: files.map((f) => fileDiff(f.path)).join(""),
});

const open = async () => {
  const content: ThreadContent = {
    thread: {
      id: "a",
      workspaceId: "w1",
      title: "A",
      temporary: false,
      origin: null,
      parentThreadId: null,
      parentRunId: null,
      createdAt: 1,
      updatedAt: 1,
    },
    draft: draft(),
    runs: [run("r1", { threadId: "a", mode: "build", review: "open" })],
    helpers: [],
    broughtFrom: null,
    copiedFrom: null,
  };
  core.threads.set("a", content);
  await state.openThread("a");
};
const sent = (name: string) => core.calls.filter(([n]) => n === name).map(([, args]) => args);
const show = () =>
  render(() => (
    <Proposal
      run={state.runs()[0] as never}
      nameOf={(id) => (id === "r2" ? 'the helper "Write tests"' : "another conversation")}
      onHandled={() => {}}
      onPreview={() => {}}
    />
  ));
const add = () => screen.getByRole("button", { name: /^Add/ }) as HTMLButtonElement;

beforeEach(async () => {
  core.threads.clear();
  setWorkspace({ id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace);
  await state.newThread();
  await open();
  core.calls.length = 0;
});
afterEach(cleanup);

describe("reviewing proposed files", () => {
  it("adds only the files that are still ticked", async () => {
    core.proposal = proposal([
      { path: "keep.txt", status: "M ", fit: "clean", alsoIn: [] },
      { path: "skip.txt", status: "M ", fit: "clean", alsoIn: [] },
    ]);
    show();
    await screen.findByRole("checkbox", { name: "Include skip.txt" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Include skip.txt" }));
    expect(screen.getByText(/Files you leave out are discarded/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add 1 file to project" }));
    await waitFor(() =>
      expect(sent("agent_accept")).toEqual([{ runId: "r1", paths: ["keep.txt"] }]),
    );
  });

  it("will not add a file that no longer fits, until it is left out", async () => {
    core.proposal = proposal([
      { path: "ok.txt", status: "M ", fit: "clean", alsoIn: [] },
      { path: "clash.txt", status: "M ", fit: "conflict", alsoIn: [] },
    ]);
    show();
    await screen.findByText(/You changed the same lines since this started/);
    expect(add().disabled).toBe(true);
    expect(screen.getByText(/Files that no longer fit must be left out/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Include clash.txt" }));
    expect(add().disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Add 1 file to project" }));
    await waitFor(() => expect(sent("agent_accept")).toEqual([{ runId: "r1", paths: ["ok.txt"] }]));
  });

  it("says when another helper also changed the same file", async () => {
    core.proposal = proposal([
      { path: "shared.txt", status: "M ", fit: "changed", alsoIn: ["r2"] },
    ]);
    show();
    expect(await screen.findByText(/You edited this file since/)).toBeTruthy();
    expect(screen.getByText(/Also changed by the helper "Write tests"/)).toBeTruthy();
  });

  it("discards every file, including ones that were left out of Add", async () => {
    core.proposal = proposal([{ path: "keep.txt", status: "M ", fit: "clean", alsoIn: [] }]);
    show();
    await screen.findByRole("checkbox", { name: "Include keep.txt" });
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(sent("agent_reject")).toEqual([{ runId: "r1" }]));
    expect(sent("agent_accept")).toEqual([]);
  });

  it("cannot add nothing", async () => {
    core.proposal = proposal([{ path: "only.txt", status: "M ", fit: "clean", alsoIn: [] }]);
    show();
    await screen.findByRole("checkbox", { name: "Include only.txt" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Include only.txt" }));
    expect(add().disabled).toBe(true);
    fireEvent.click(add());
    expect(sent("agent_accept")).toEqual([]);
  });
});
