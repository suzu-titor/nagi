// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentApproval, AgentProvider, ThreadContent, Workspace } from "../../lib/contracts";
import { draft, note, page, run } from "./fixtures";

const core = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  threads: new Map<string, unknown>(),
  fail: new Set<string>(),
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  on: async () => () => {},
  call: async (name: string, args: Record<string, unknown>) => {
    core.calls.push([name, structuredClone(args)]);
    if (core.fail.has(name)) throw new Error(`${name} failed`);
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
Element.prototype.scrollTo = () => {};

const { setWorkspace } = await import("../../lib/app-state");
const state = await import("./state");
const { Composer } = await import("./Composer");
const { Permissions } = await import("./Permissions");
const { Proposal } = await import("./Proposal");
const { Reply } = await import("./Reply");
const { DiffView } = await import("../build/DiffView");

const thread = { id: "a", workspaceId: "w1", title: "A", temporary: false };
const open = async (patch: Partial<ThreadContent>) => {
  const whole = { thread, draft: draft(), runs: [], helpers: [], ...patch };
  core.threads.set("a", whole);
  await state.openThread("a");
};
const provider = (id: AgentProvider["id"], patch: Partial<AgentProvider> = {}): AgentProvider => ({
  ...{ id, name: id, available: true, version: "1", reason: null, models: [] },
  ...{ readingReason: null, helpersReason: null, asksEdits: true, efforts: [] },
  ...patch,
});
const surface = { compact: false, pageId: null, onOpenUrl: () => {}, onTrust: () => {} };
const sent = (name: string) => core.calls.filter(([n]) => n === name).map(([, args]) => args);

beforeEach(async () => {
  core.threads.clear();
  core.fail.clear();
  setWorkspace({ id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace);
  state.setProviders([provider("claude"), provider("codex")]);
  await state.newThread();
  core.calls.length = 0;
});

afterEach(cleanup);

describe("permission", () => {
  const ask = (requestId: string, askedAt: number): AgentApproval => ({
    ...{ requestId, name: "Bash", detail: requestId, answer: null, askedAt, said: null },
  });
  const allow = () => screen.getAllByRole("button", { name: "Allow once" }) as HTMLButtonElement[];

  it("cannot be given to a request that has just moved under the pointer", async () => {
    const approvals = [ask("first", 1), ask("second", 2)];
    await open({ runs: [run("r1", { threadId: "a", state: "waiting", approvals })] });
    render(() => <Permissions />);
    expect(allow()[0]?.disabled).toBe(true);
    await waitFor(() => expect(allow()[0]?.disabled).toBe(false));
    const second = allow()[1];
    fireEvent.click(allow()[0] as HTMLElement);
    await waitFor(() => expect(allow()).toHaveLength(1));
    // The same card as before, now first, and not ready for the rest of a double click.
    expect(allow()[0]).toBe(second);
    expect(allow()[0]?.disabled).toBe(true);
    fireEvent.click(allow()[0] as HTMLElement);
    expect(sent("agent_respond").map((a) => a.requestId)).toEqual(["first"]);
  });

  it("stays open and says so when the answer did not arrive", async () => {
    core.fail.add("agent_respond");
    await open({
      runs: [run("r1", { threadId: "a", state: "waiting", approvals: [ask("q", 1)] })],
    });
    render(() => <Permissions />);
    await waitFor(() => expect(allow()[0]?.disabled).toBe(false));
    fireEvent.click(allow()[0] as HTMLElement);
    await screen.findByText(/didn't arrive/);
    expect(allow()[0]?.disabled).toBe(false);
  });
});

describe("a reply", () => {
  const streaming = () =>
    run("r1", {
      ...{ threadId: "a", state: "running", seq: 3, context: [page("S1", ["P"])] },
      transcript: [
        { kind: "text", text: "Intro [S1.p1]" },
        { kind: "tool", name: "Read", detail: "a" },
        { kind: "text", text: "More" },
      ],
    });
  const more = { threadId: "a", runId: "r1", at: 1, seq: 4, kind: "text", text: " words" } as const;

  it("leaves what is on screen alone while more is written", async () => {
    await open({ runs: [streaming()] });
    const { container } = render(() => (
      <Reply run={state.runs()[0] as never} onOpenUrl={() => {}} />
    ));
    const intro = container.querySelector(".md")?.firstChild;
    const steps = container.querySelector("details") as HTMLDetailsElement;
    steps.open = true;
    fireEvent.click(container.querySelector("a.md-cite") as HTMLElement);
    state.receive(more);
    expect(container.textContent).toContain("More words");
    expect(container.querySelector(".md")?.firstChild).toBe(intro);
    expect(container.querySelector("details")).toBe(steps);
    expect(steps.open).toBe(true);
    expect(container.querySelector("a.md-cite")?.hasAttribute("data-open")).toBe(true);
  });

  it("says what was allowed, and names a helper's task in quotes and a command in code", () => {
    const answered = (requestId: string, answer: AgentApproval["answer"]): AgentApproval => ({
      ...{ requestId, name: "Bash", detail: requestId, answer, askedAt: 1, said: null },
    });
    const shown = (...answers: AgentApproval["answer"][]) => {
      const { container, unmount } = render(() => (
        <Reply
          run={run("r1", {
            approvals: answers.map((answer, i) => answered(`q${i}`, answer)),
            transcript: [
              { kind: "tool", name: "mcp__nagi__delegate", detail: "Edge cases" },
              { kind: "tool", name: "Bash", detail: "pnpm test" },
            ],
          })}
          onOpenUrl={() => {}}
        />
      ));
      const text = container.textContent;
      expect(container.querySelector("li q")?.textContent).toBe("Edge cases");
      expect(container.querySelector("li code")?.textContent).toBe("pnpm test");
      unmount();
      return text;
    };
    expect(shown("allowed")).toContain("You allowed 1 request");
    expect(shown("refused", "refused")).toContain("You didn't allow 2 requests");
    expect(shown("allowed", "allowed", "refused", "expired")).toContain(
      "You allowed 2 requests, didn't allow 1, 1 ended before you answered",
    );
  });
});

describe("proposed changes", () => {
  const failing = () => (
    <Proposal
      run={run("r1", { mode: "build", review: "open" })}
      nameOf={() => ""}
      onHandled={() => {}}
      onPreview={() => {}}
    />
  );
  it("offer another try when they cannot be loaded, and cannot be added blind", async () => {
    core.fail.add("agent_proposal");
    render(failing);
    await screen.findByText(/agent_proposal failed/);
    screen.getByRole("button", { name: "Try again" });
    const add = screen.getByRole("button", { name: /^Add/ }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
  });

  it("draw the lines of a file only once it is opened, and long ones in steps", () => {
    const lines = Array.from({ length: 5_000 }, (_, i) => `+l${i}`).join("\n");
    const head = "diff --git a/x b/x\nnew file mode 100644\n--- /dev/null\n+++ b/x\n";
    const diff = `${head}@@ -0,0 +1,5000 @@\n${lines}\n`;
    const closed = render(() => <DiffView closed diff={diff} />);
    expect(closed.container.querySelectorAll("tr")).toHaveLength(0);
    closed.unmount();
    const { container } = render(() => <DiffView diff={diff} />);
    const first = container.querySelectorAll("tr").length;
    expect(first).toBeLessThan(1_000);
    fireEvent.click(screen.getByRole("button", { name: /Show more/ }));
    expect(container.querySelectorAll("tr").length).toBeGreaterThan(first);
  });
});

describe("the message box", () => {
  it("does not take the keyboard from another place after sending", async () => {
    await open({ draft: draft({ text: "go" }) });
    const elsewhere = document.body.appendChild(document.createElement("textarea"));
    render(() => <Composer {...surface} />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    elsewhere.focus();
    await waitFor(() => expect(sent("ask_start")).toHaveLength(1));
    await waitFor(() => expect(state.sending()).toBe(false));
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it("says why nothing can answer", () => {
    state.setProviders([provider("codex", { readingReason: "Codex can only build." })]);
    render(() => <Composer {...surface} />);
    screen.getByText(/Codex can only build/);
  });

  it("keeps pasted text when there is no room for it", async () => {
    const attachments = Array.from({ length: 20 }, (_, i) => note(`n${i}`, "x"));
    await open({ draft: draft({ attachments }) });
    render(() => <Composer {...surface} />);
    state.setNotice("The page could not be read.", true);
    fireEvent.click(screen.getByRole("button", { name: "Paste text instead" }));
    const box = screen.getByRole("textbox", { name: "Text to add" }) as HTMLTextAreaElement;
    fireEvent.input(box, { target: { value: "a long paste" } });
    fireEvent.click(screen.getByRole("button", { name: "Add text" }));
    expect(box.value).toBe("a long paste");
    screen.getByText(/20 attachments/);
  });

  it("asks again when an agreement was for another conversation", async () => {
    await open({ runs: [run("r1")], draft: draft({ provider: "codex", text: "x" }) });
    render(() => <Composer {...surface} />);
    const send = () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Share with ChatGPT" }));
    expect(send().disabled).toBe(false);
    const other = { thread: { ...thread, id: "b" }, helpers: [] };
    core.threads.set("b", {
      ...other,
      runs: [run("r2")],
      draft: draft({ provider: "codex", text: "y" }),
    });
    await state.openThread("b");
    expect(send().disabled).toBe(true);
  });

  it("lets ordinary text be dropped into it", () => {
    const { container } = render(() => <Composer {...surface} />);
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    container.querySelector(".cv-box > textarea")?.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(false);
  });
});
