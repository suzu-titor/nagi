// @vitest-environment jsdom
/** Requests of builds that come to the person, wherever they are. */
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenQuestion } from "../../lib/contracts";
import { core, fillWindow, harbour, layOut } from "./fake-core";

const open = vi.hoisted(() => ({ questions: [] as OpenQuestion[] }));
vi.mock("../../lib/ipc", async (original) => {
  const fake = await (await import("./fake-core")).fakeIpc(original as never);
  const call = fake.call as (name: string, args?: unknown) => Promise<unknown>;
  return {
    ...fake,
    call: async (name: string, args: Record<string, unknown>) => {
      const answer = await call(name, args);
      if (name === "agent_questions") return structuredClone(open.questions);
      return answer;
    },
  };
});
const chimed = vi.hoisted(() => vi.fn());
vi.mock("./chime", () => ({ chime: chimed }));

const { default: App } = await import("../../App");
await import("../conversation/Conversation");
const { closeWorkspace, openWorkspace, setSession, setSettings, settings } = await import(
  "../../lib/app-state"
);
vi.setConfig({ testTimeout: 30_000 });

const ask = (id: string, patch: Partial<OpenQuestion> = {}): OpenQuestion => ({
  ...{ requestId: id, runId: `run-${id}`, name: "Bash", detail: `echo ${id}`, askedAt: 1 },
  ...{ workspaceId: harbour.id, threadId: `thread-${id}`, title: `Task ${id}`, helper: null },
  ...patch,
});
const arrive = (...all: OpenQuestion[]) => {
  open.questions = [...open.questions, ...all];
  const at = all[0] as OpenQuestion;
  core.emit("agent:event", {
    ...{ runId: at.runId, threadId: at.threadId, at: 1, seq: 1 },
    ...{ kind: "approval", requestId: at.requestId, name: at.name, detail: at.detail },
  } as never);
};
const card = (name: RegExp) => screen.findByRole("dialog", { name });
const settled = () => new Promise((done) => setTimeout(done, 560));

beforeEach(async () => {
  core.reset();
  layOut(() => 0);
  open.questions = [];
  chimed.mockClear();
  fillWindow(1440);
  render(() => <App panes={{}} />);
  await waitFor(() => expect(core.named("settings_load")).toHaveLength(1));
  await openWorkspace(harbour);
  await screen.findByRole("button", { name: "More" });
});
afterEach(async () => {
  cleanup();
  setSession({ layout: "browse" });
  await closeWorkspace();
});

describe("a request from elsewhere", () => {
  it("comes with one sound for several, and leaves the keyboard alone", async () => {
    const before = document.activeElement;
    arrive(ask("a"), ask("b", { helper: "Write tests" }));
    const pop = await card(/2 requests need you/);
    expect(pop.dataset.size).toBe("narrow");
    expect(pop.dataset.region).toBe("alert");
    expect(screen.getByRole("group", { name: "Task a asks" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Write tests asks" })).toBeTruthy();
    expect(chimed).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(before);
    expect(core.named("frame_hole").at(-1)).toHaveProperty("hole.width");
  });

  it("says where the work would happen", async () => {
    const tree = { kind: "worktree", branch: "fix-tides", base: null, path: null } as const;
    arrive(
      ask("a", { place: { kind: "project" } }),
      ask("b", { place: tree }),
      ask("c", { place: { kind: "copy" } }),
    );
    await card(/3 requests need you/);
    const says = (id: string) => screen.getByRole("group", { name: `Task ${id} asks` }).textContent;
    expect(says("a")).toContain(` in ${harbour.name}`);
    expect(says("b")).toContain(` in ${harbour.name}, on fix-tides`);
    expect(says("c")).toContain(` in its copy of ${harbour.name}`);
  });

  it("goes with its answer, and what to do instead goes along", async () => {
    arrive(ask("a"));
    await card(/A build needs you/);
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Say something else" }));
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.input(screen.getByRole("textbox", { name: "What it should do instead" }), {
      target: { value: " Use pnpm. " },
    });
    fireEvent.click(send);
    await waitFor(() =>
      expect(core.named("agent_respond")).toEqual([
        { runId: "run-a", requestId: "a", allow: false, said: "Use pnpm." },
      ]),
    );
  });

  it("can let the whole build go on alone", async () => {
    arrive(ask("a"));
    await card(/A build needs you/);
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Allow everything in this build" }));
    await waitFor(() =>
      expect(core.named("agent_permission")).toEqual([{ runId: "run-a", permission: "auto" }]),
    );
  });

  it("stays away once put off, until another one comes", async () => {
    arrive(ask("a"));
    await card(/A build needs you/);
    fireEvent.click(screen.getByRole("button", { name: "Answer later" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(core.named("frame_hole").at(-1)).toEqual({ hole: null });
    arrive(ask("b"));
    await card(/A build needs you/);
    expect(screen.getByRole("group", { name: "Task b asks" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Task a asks" })).toBeNull();
  });

  it("is only heard while the list beside a build shows it, and comes once that is left", async () => {
    setSession({ layout: "build" });
    setSession("panels", "build", "railOpen", true);
    arrive(ask("a"));
    await waitFor(() => expect(chimed).toHaveBeenCalledTimes(1));
    await settled();
    expect(screen.queryByRole("dialog")).toBeNull();
    setSession({ layout: "browse" });
    await card(/A build needs you/);
  });

  it("makes no sound and shows nothing by itself when that is turned off", async () => {
    const now = settings();
    if (now) setSettings({ ...now, ai: { ...now.ai, requests: false, sound: false } });
    await settled();
    const before = core.named("agent_questions").length;
    arrive(ask("a"));
    await waitFor(() => expect(core.named("agent_questions")).toHaveLength(before + 1));
    await settled();
    expect(chimed).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
