// @vitest-environment jsdom
/** Requests of builds that come to the person, wherever they are. */
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { T3Ask } from "../../lib/commands/t3";
import type { OpenQuestion } from "../../lib/contracts";
import { core, fillWindow, harbour, layOut } from "./fake-core";

const open = vi.hoisted(() => ({ questions: [] as OpenQuestion[], service: false }));
vi.mock("../../lib/ipc", async (original) => {
  const fake = await (await import("./fake-core")).fakeIpc(original as never);
  const call = fake.call as (name: string, args?: unknown) => Promise<unknown>;
  return {
    ...fake,
    call: async (name: string, args: Record<string, unknown>) => {
      const answer = await call(name, args);
      if (name === "agent_questions") return structuredClone(open.questions);
      if (name === "t3_here") return open.service;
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
const { askWhetherHere } = await import("../t3");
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

  it("takes a written answer also when another request arrives just then", async () => {
    arrive(ask("a"));
    await card(/A build needs you/);
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Say something else" }));
    const box = screen.getByRole("textbox", { name: "What it should do instead" });
    fireEvent.input(box, { target: { value: "Use pnpm." } });
    arrive(ask("b"));
    await card(/2 requests need you/);
    // A plain yes still waits, as it could be meant for what stood there before.
    const allow = screen.getAllByRole("button", { name: /^Allow/ })[0] as HTMLButtonElement;
    expect(allow.disabled || allow.getAttribute("aria-disabled") === "true").toBe(true);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "What it should do instead" }), {
      key: "Enter",
    });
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

describe("a request in Build's own service", () => {
  const yesOrNo: T3Ask = {
    ...{ requestId: "r1", askedAt: 1, name: "Write", detail: "Write herbs.md" },
    ...{ questions: null, there: false },
  };
  const waits = async (...asks: T3Ask[]) => {
    open.service = true;
    await askWhetherHere();
    core.emit("t3:threads", [
      {
        ...{ id: "t1", workspaceId: harbour.id, title: "Herbs", state: "permission", page: null },
        ...{ asks, unread: false, settled: false, createdAt: 1, updatedAt: 1 },
      },
    ] as never);
    await settled();
  };
  afterEach(async () => {
    core.emit("t3:threads", [] as never);
    open.service = false;
    await askWhetherHere();
  });
  const answers = () => core.named("t3_answer");
  const about = { threadId: "t1", requestId: "r1" };

  it("is allowed from the corner, and nothing answers before", async () => {
    await waits(yesOrNo);
    await card(/A build needs you/);
    const group = screen.getByRole("group", { name: "Herbs asks" });
    expect(group.textContent).toContain("wants to change a file");
    expect(group.textContent).toContain("Write herbs.md");
    // This one is not Nagi's to let go of altogether.
    expect(screen.queryByRole("button", { name: /Allow everything/ })).toBeNull();
    expect(answers()).toHaveLength(0);
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toEqual({ ...about, allow: true, said: null, answers: null });
    expect(core.named("agent_respond")).toHaveLength(0);
  });

  it("is refused with words", async () => {
    await waits(yesOrNo);
    await settled();
    fireEvent.click(await screen.findByRole("button", { name: "Say something else" }));
    const box = screen.getByLabelText("What it should do instead");
    fireEvent.input(box, { target: { value: "Use a list" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toEqual({ ...about, allow: false, said: "Use a list", answers: null });
  });

  it("offers the choices of a question, and words of one's own", async () => {
    const options = ["Basil", "Mint"].map((label) => ({ value: label, label, description: "" }));
    const questions = [
      { id: "first", question: "Which herb?", options, several: false, own: true },
      { id: "more", question: "What else?", options, several: true, own: false },
    ];
    await waits({ ...yesOrNo, name: "question", detail: "", questions });
    await settled();
    const send = () => screen.getByRole("button", { name: "Answer" }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Mint" }));
    for (const name of ["Basil", "Mint"]) fireEvent.click(screen.getByRole("checkbox", { name }));
    fireEvent.input(screen.getByLabelText("Something else: Which herb?"), {
      target: { value: "Sage" },
    });
    fireEvent.click(send());
    await waitFor(() => expect(answers()).toHaveLength(1));
    const given = { first: "Sage", more: ["Basil", "Mint"] };
    expect(answers()[0]).toEqual({ ...about, allow: null, said: null, answers: given });
  });

  it("leads to Build for what only Build can show", async () => {
    await waits({ ...yesOrNo, there: true });
    await card(/A build needs you/);
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open in Build" })).toBeTruthy();
  });
});
