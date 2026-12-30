// @vitest-environment jsdom
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProvider, Workspace } from "../../lib/contracts";
import { page } from "./fixtures";

const core = vi.hoisted(() => ({
  asked: [] as string[],
  found: null as Promise<unknown> | null,
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  on: async () => () => {},
  call: async (name: string, args: { workspaceId?: string }) => {
    core.asked.push(name);
    if (name === "agent_providers" && core.found) return core.found;
    if (name === "ask_start") return "run";
    if (name === "thread_create") return { id: "made", workspaceId: args.workspaceId, title: "" };
    return name === "thread_list" ? [] : null;
  },
}));

const { setWorkspace } = await import("../../lib/app-state");
const state = await import("./state");
const { Composer } = await import("./Composer");

// The first test also waits for everything to load, which is slow on a busy computer.
vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 5_000 });

const claude: AgentProvider = {
  ...{ id: "claude", name: "Claude Code", available: true, version: "1", reason: null },
  ...{ readingReason: null, helpersReason: null, asksEdits: true, efforts: [], models: [] },
};
const show = () =>
  render(() => <Composer compact pageId="t1" onOpenUrl={() => {}} onTrust={() => {}} />);
const box = () => screen.getByRole("textbox", { name: "Ask a question" });
const send = () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
const ready = () =>
  state.patchDraft({ text: "Summarize this page", attachments: [page("S1", ["P"])] });
/** Long enough for anything that was going to take the keyboard. */
const settle = () => new Promise((done) => setTimeout(done, 60));

beforeEach(async () => {
  setWorkspace({ id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace);
  state.setProviders([claude]);
  await state.newThread();
});
afterEach(cleanup);

describe("a message that only needs a look", () => {
  it("lets Send take focus while assistants are still being found", async () => {
    state.setProviders(null);
    show();
    ready();
    state.focusSend();
    await waitFor(() => expect(document.activeElement).toBe(send()));
    expect(send().disabled).toBe(false);
    state.setProviders([claude]);
    await waitFor(() => expect(document.activeElement).toBe(send()));
  });

  it("goes to the message box that can be seen, not to one that is hidden", async () => {
    const surface = { compact: true, pageId: "t1", onOpenUrl: () => {}, onTrust: () => {} };
    render(() => (
      <>
        <div hidden>
          <Composer {...surface} />
        </div>
        <main>
          <Composer {...surface} />
        </main>
      </>
    ));
    state.focusComposer();
    await waitFor(() => expect(document.activeElement?.tagName).toBe("TEXTAREA"));
    expect(document.activeElement?.closest("main")).not.toBeNull();
  });

  it("leaves the keyboard with someone who has started to type", async () => {
    show();
    state.focusSend();
    await waitFor(() => expect(document.activeElement).toBe(box()));
    fireEvent.keyDown(box(), { key: "W" });
    ready();
    await settle();
    expect(send().disabled).toBe(false);
    expect(document.activeElement).toBe(box());
  });

  it("leaves the keyboard where the person went meanwhile", async () => {
    const elsewhere = document.body.appendChild(document.createElement("input"));
    show();
    state.focusSend();
    await waitFor(() => expect(document.activeElement).toBe(box()));
    elsewhere.focus();
    ready();
    await settle();
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it("stands back when the window lost the keyboard, for example to a web page", async () => {
    show();
    state.focusSend();
    await waitFor(() => expect(document.activeElement).toBe(box()));
    fireEvent.blur(box());
    ready();
    await settle();
    expect(document.activeElement).toBe(box());
  });

  it("does not come back to an old request", async () => {
    show();
    ready();
    state.focusSend();
    await waitFor(() => expect(document.activeElement).toBe(send()));
    cleanup();
    show();
    await settle();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("a message sent before the assistants are found", () => {
  const pressed = () => {
    let found!: (all: AgentProvider[]) => void;
    core.found = new Promise((done) => {
      found = done;
    });
    core.asked.length = 0;
    state.setProviders(null);
    show();
    state.patchDraft({ text: "What does this article say?" });
    fireEvent.click(send());
    return () => found([claude]);
  };
  afterEach(() => {
    core.found = null;
  });

  it("goes once they are, also when the page beside it was read meanwhile", async () => {
    const found = pressed();
    await screen.findByText("Waiting to find an assistant before sending.");
    state.patchDraft({ attachments: [page("S1", ["P"])] });
    found();
    await waitFor(() => expect(core.asked).toContain("ask_start"));
    expect(state.draft().text).toBe("");
  });

  it("stays when the person went on writing, and says so", async () => {
    const found = pressed();
    await screen.findByText("Waiting to find an assistant before sending.");
    state.patchDraft({ text: "What does this article say about" });
    found();
    await screen.findByText(/^Something changed before this could be sent/);
    expect(core.asked).not.toContain("ask_start");
    expect(state.draft().text).toBe("What does this article say about");
  });
});

describe("a notice", () => {
  it("offers its ways on, at most two, and goes away when one is taken", async () => {
    show();
    const [again, whole] = [vi.fn(), vi.fn()];
    const third = { label: "A third", run: vi.fn() };
    const actions = [{ label: "Try again", run: again }, { label: "The page", run: whole }, third];
    state.setNotice("Nothing is selected.", false, actions);
    expect(screen.queryByRole("button", { name: "A third" })).toBeNull();
    state.setNotice("Nothing is selected.", true, actions);
    expect(screen.queryByRole("button", { name: "The page" })).toBeNull();
    screen.getByRole("button", { name: "Paste text instead" });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(again).toHaveBeenCalledOnce();
    expect(screen.queryByText("Nothing is selected.")).toBeNull();
  });
});

describe("what goes along", () => {
  it("says how much of a page was read without being opened", () => {
    show();
    const whole = page("S1", ["P"]);
    const part = { ...page("S2", ["P"]), omitted: { truncated: true, frames: 0, fields: 0 } };
    const framed = { ...page("S3", ["P"]), omitted: { truncated: false, frames: 1, fields: 0 } };
    const chosen = { ...page("S4", ["P"]), kind: "selection" as const };
    state.patchDraft({ attachments: [whole, part, framed, chosen] });
    const chips = screen.getAllByTitle("Show the exact text").map((c) => c.textContent);
    expect(chips).toEqual([
      "S1Page S1whole page",
      "S2Page S2first part only",
      "S3Page S31 frame left out",
      "S4Page S4selected text",
    ]);
  });
});
