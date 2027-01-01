// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProvider, Settings, ThreadContent, Workspace } from "../../lib/contracts";
import { AI, type Ai } from "../../lib/prefs/ai";
import { MenuHost } from "../../ui";
import { draft, run } from "./fixtures";

const core = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  threads: new Map<string, unknown>(),
  list: [] as unknown[],
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  on: async () => () => {},
  call: async (name: string, args: Record<string, unknown>) => {
    core.calls.push([name, structuredClone(args)]);
    if (name === "thread_open") return structuredClone(core.threads.get(args.threadId as string));
    if (name === "thread_list") return core.list;
    if (name === "thread_create") return { ...thread, id: "made" };
    if (name === "agent_start" || name === "ask_start") return "r9";
    return null;
  },
}));
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const { setWorkspace, setSettings, settings } = await import("../../lib/app-state");
const state = await import("./state");
const { Composer } = await import("./Composer");
const { Activity } = await import("./Activity");
const { AgentSettings } = await import("./AgentSettings");
const { useSeen, keepUnread } = await import("./seen");

const thread = { id: "a", workspaceId: "w1", title: "A", temporary: false };
const open = async (patch: Partial<ThreadContent> = {}) => {
  core.threads.set("a", { thread, draft: draft(), runs: [], helpers: [], ...patch });
  await state.openThread("a");
};
const provider = (id: AgentProvider["id"], patch: Partial<AgentProvider> = {}): AgentProvider => ({
  ...{ id, name: id[0]?.toUpperCase() + id.slice(1), available: true, version: "1", reason: null },
  ...{ readingReason: null, helpersReason: null, asksEdits: true, efforts: ["low", "high"] },
  models: [
    { id: "big", name: "Big", efforts: ["low", "high", "max"] },
    { id: "small", name: "Small", efforts: [] },
  ],
  ...patch,
});
const claude = provider("claude");
const codex = provider("codex", {
  ...{ asksEdits: false, efforts: [], models: [] },
  helpersReason: "Only Claude Code can start helpers by itself for now.",
});
const kimi = provider("kimi", { available: false, reason: "Kimi Code is not installed." });
const prefer = (ai: Partial<Ai>) => setSettings({ ai: { ...AI, ...ai } } as Settings);

const surface = { compact: false, pageId: null, onOpenUrl: () => {}, onTrust: vi.fn() };
const show = () =>
  render(() => (
    <>
      <Composer {...surface} />
      <MenuHost />
    </>
  ));
const sent = (name: string) => core.calls.filter(([n]) => n === name).map(([, args]) => args);
const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const type = (value: string) => {
  fireEvent.input(box(), { target: { value } });
  box().setSelectionRange(value.length, value.length);
  fireEvent.input(box());
};
const press = (key: string) => fireEvent.keyDown(box(), { key });
const offered = () =>
  within(screen.getByRole("listbox", { name: "Commands" }))
    .getAllByRole("option")
    .map((o) => o.querySelector("span")?.textContent);

beforeEach(async () => {
  core.threads.clear();
  core.list = [];
  setWorkspace({ id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace);
  prefer({});
  state.setProviders([claude, codex, kimi]);
  await state.newThread();
  core.calls.length = 0;
});
afterEach(cleanup);

describe("what a message starts with", () => {
  it("follows the settings, for questions and builds apart", async () => {
    const ask = { askProvider: "claude", askModel: "small" };
    prefer({ ...ask, buildProvider: "codex", effort: "high" });
    // Browse picks by itself.
    state.setConversation("mode", "research");
    expect(state.chosenProvider()?.id).toBe("claude");
    expect(state.chosenModel()).toBe("small");
    // Small can't be told how hard to think, so nothing is claimed about it.
    expect(state.chosenEffort()).toBeNull();
    state.patchDraft({ mode: "build" });
    expect(state.chosenProvider()?.id).toBe("codex");
    prefer({ buildProvider: "claude", buildModel: "big", effort: "high" });
    expect([state.chosenModel(), state.chosenEffort()]).toEqual(["big", "high"]);
    state.setConversation("mode", "browse");
  });

  it("picks the model for a question in Browse, a smarter one when it gets harder", async () => {
    const more = { efforts: ["low", "medium"] };
    const models = ["Opus 5.6", "Sonnet 5.6", "Haiku 5.5"].map((name) => ({
      ...{ id: name.split(" ")[0]?.toLowerCase() as string, name, ...more },
    }));
    state.setProviders([provider("claude", { models })]);
    prefer({ askProvider: "claude", askModel: "opus" });
    const ask = (text: string) => open({ draft: draft({ text }) });
    state.setConversation("mode", "browse");
    await ask("What is a sill?");
    expect([state.chosenModel(), state.chosenEffort()]).toEqual(["haiku", "low"]);
    // Longer work goes to the one that was set for it.
    expect(state.pickedModel()).toBe("opus");
    state.patchDraft({ text: "Compare the two harbours" });
    expect([state.chosenModel(), state.chosenEffort()]).toEqual(["sonnet", "medium"]);
    await state.send();
    expect(sent("ask_start")[0]).toMatchObject({ model: "sonnet", effort: "medium" });
    // Only the message got that model. The conversation goes on picking.
    expect(state.draft()).toMatchObject({ provider: "claude", model: null, effort: null });
    state.choose({ model: "opus" });
    expect(state.chosenModel()).toBe("opus");
    expect(state.automatic()).toBeNull();
    state.choose({ model: null });
    expect(state.automatic()).not.toBeNull();
    state.setConversation("mode", "research");
    state.patchDraft({ provider: null });
    expect(state.chosenModel()).toBe("opus");
    state.setConversation("mode", "browse");
  });

  it("sends the choices, and keeps them with the conversation", async () => {
    prefer({ buildProvider: "claude", buildModel: "big", effort: "high", helpersAtOnce: 3 });
    await open({ draft: draft({ text: "Fix it", mode: "build", helpersAtOnce: 2 }) });
    await state.send();
    expect(sent("agent_start")[0]).toMatchObject({
      ...{ provider: "claude", model: "big", effort: "high", helpers: true, helpersAtOnce: 2 },
    });
    expect(state.draft()).toMatchObject({ provider: "claude", model: "big", effort: "high" });
  });

  it("does not build with a provider that can't ask when every change has to wait", () => {
    prefer({ approvals: "all" });
    expect(state.canUse(codex, "build")).toBe(false);
    expect(state.canUse(codex, "ask")).toBe(true);
    expect(state.canUse(claude, "build")).toBe(true);
  });
});

describe("choosing in the composer", () => {
  it("offers effort only where the model knows it", async () => {
    await open({ draft: draft({ text: "Why?", provider: "claude", model: "big" }) });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Claude, Big" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Effort/ }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Highest" }));
    expect(state.draft().effort).toBe("max");
    expect(screen.getByRole("button", { name: "Claude, Big, Highest effort" })).toBeTruthy();
    state.choose({ model: "small" });
    fireEvent.click(screen.getByRole("button", { name: "Claude, Small" }));
    expect(screen.queryByRole("menuitem", { name: /^Effort/ })).toBeNull();
  });

  it("shows an assistant that is not there with the reason", async () => {
    await open({ draft: draft({ text: "Why?" }) });
    show();
    fireEvent.click(screen.getByRole("button", { name: /^Claude.*picked automatically$/ }));
    const why = screen.getByRole("menuitem", { name: "Kimi Code is not installed." });
    expect((why as HTMLButtonElement).disabled).toBe(true);
  });

  it("lets a message use fewer helpers than the settings allow, never more", async () => {
    prefer({ helpersAtOnce: 3 });
    await open({ draft: draft({ text: "Fix it", mode: "build" }) });
    show();
    fireEvent.click(screen.getByRole("button", { name: "up to 3 at once" }));
    const choices = screen.getAllByRole("menuitemradio").map((i) => i.textContent);
    expect(choices).toEqual(["One at a time", "Up to 2 at once", "Up to 3 at once"]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "One at a time" }));
    expect(state.draft().helpersAtOnce).toBe(1);
    expect(screen.getByRole("button", { name: "one at a time" })).toBeTruthy();
  });
});

describe("commands typed with a slash", () => {
  it("offers what works now, and takes the chosen one with the keyboard", async () => {
    await open();
    show();
    type("/");
    expect(offered()).toEqual(["/build", "/plan", "/research", "/model", "/effort", "/new"]);
    type("/bu");
    expect(offered()).toEqual(["/build"]);
    press("Enter");
    expect(state.draft()).toMatchObject({ mode: "build", text: "" });
    expect(screen.queryByRole("listbox")).toBeNull();
    // Building can hand work over, so now there is one more.
    type("/de");
    expect(offered()).toEqual(["/delegate"]);
    expect(sent("ask_start")).toEqual([]);
  });

  it("goes on to the choices, and leaves the rest of the message alone", async () => {
    await open();
    show();
    type("/model ");
    press("ArrowDown");
    press("Tab");
    expect(state.draft()).toMatchObject({ provider: "claude", model: "big", text: "" });
    type("What is a tide? /effort hi");
    press("Enter");
    expect(state.draft()).toMatchObject({ effort: "high", text: "What is a tide? " });
  });

  it("does the command as soon as a space follows it", async () => {
    await open();
    show();
    type("/build ");
    expect(state.draft()).toMatchObject({ mode: "build", text: "" });
    type("/plan ");
    expect(state.draft().text).toContain("Make a plan for this first");
  });

  it("closes with Escape and then sends the text as it is", async () => {
    await open();
    show();
    type("/build");
    press("Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    press("Enter");
    await waitFor(() => expect(sent("ask_start")[0]).toMatchObject({ text: "/build" }));
  });

  it("settles the conversation, but not while changes wait", async () => {
    await open({ runs: [run("r1", { threadId: "a" })] });
    show();
    type("/settle");
    press("Enter");
    expect(sent("thread_mark")).toEqual([{ threadId: "a", mark: "settle" }]);
    await open({ runs: [run("r1", { threadId: "a", mode: "build", review: "open" })] });
    type("/settle");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("makes no conversation for a command alone", async () => {
    show();
    type("/ne");
    expect(sent("thread_create")).toEqual([]);
    type("Why?");
    await waitFor(() => expect(sent("thread_create")).toHaveLength(1));
  });
});

describe("who works now", () => {
  it("shows each helper with what it does, and stops only the chosen one", async () => {
    const helper = (id: string, title: string) => ({
      thread: { ...thread, id, title, parentThreadId: "a", parentRunId: "r1" } as never,
      runs: [
        run(`${id}-run`, {
          ...{ threadId: id, mode: "build", state: "running", startedAt: Date.now() - 65_000 },
          transcript: [{ kind: "tool", name: "Edit", detail: `src/${id}.ts` }],
        }),
      ],
    });
    const lead = run("r1", { threadId: "a", mode: "build", state: "running" });
    await open({ runs: [lead], helpers: [helper("h1", "Tests"), helper("h2", "Docs")] });
    render(() => <Activity />);
    fireEvent.click(screen.getByRole("button", { name: "3 agents working" }));
    expect(screen.getByText("Editing src/h2.ts")).toBeTruthy();
    expect(screen.getAllByText(/^1:0\d$/).length).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Stop Docs" }));
    expect(sent("agent_cancel")).toEqual([{ runId: "h2-run" }]);
  });

  it("stays away while only the reply itself works", async () => {
    await open({ runs: [run("r1", { threadId: "a", state: "running" })] });
    render(() => <Activity />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("what was read", () => {
  const Shown = (props: { hidden: boolean }) => {
    let el!: HTMLDivElement;
    useSeen(() => el);
    return (
      <div hidden={props.hidden}>
        <div ref={el} />
      </div>
    );
  };
  it("counts as read only on screen, and not after being marked as unread", async () => {
    core.list = [{ ...thread, unread: true }];
    await open();
    await state.refreshList();
    render(() => <Shown hidden />);
    expect(sent("thread_mark")).toEqual([]);
    cleanup();
    render(() => <Shown hidden={false} />);
    await waitFor(() => expect(sent("thread_mark")).toEqual([{ threadId: "a", mark: "seen" }]));
    core.calls.length = 0;
    cleanup();
    keepUnread("a");
    render(() => <Shown hidden={false} />);
    expect(sent("thread_mark")).toEqual([]);
  });
});

describe("the settings for assistants", () => {
  const saved = () => (sent("settings_save").at(-1)?.settings as Settings | undefined)?.ai;

  it("saves who builds, limits, permissions and settling", async () => {
    render(() => <AgentSettings />);
    const set = (label: string, choice: string) => {
      const select = screen.getByLabelText(label) as HTMLSelectElement;
      select.selectedIndex = [...select.options].findIndex((o) => o.text === choice);
      fireEvent.change(select);
    };
    set("Builds go to", "Claude, Big");
    await waitFor(() => expect(saved()).toMatchObject({ buildProvider: "claude" }));
    expect(saved()?.buildModel).toBe("big");
    set("Builds at once", "4");
    set("Helpers at once", "1");
    set("Wait for you before", "Commands and changes to files");
    set("Settle quiet conversations", "After a week");
    const wanted = { builds: 4, helpersAtOnce: 1, approvals: "all", settleAfterDays: 7 };
    await waitFor(() => expect(saved()).toMatchObject(wanted));
    fireEvent.click(screen.getByRole("switch", { name: "Let builds hand work to helpers" }));
    expect(settings()?.ai.helpers).toBe(false);
    expect(screen.queryByLabelText("Helpers at once")).toBeNull();
  });

  it("does not offer who can't do it, and says why", () => {
    prefer({ approvals: "all" });
    render(() => <AgentSettings />);
    const options = [...(screen.getByLabelText("Builds go to") as HTMLSelectElement).options];
    expect(options.map((o) => o.text)).toEqual([
      ...["The first that is ready", "Claude, its default", "Claude, Big", "Claude, Small"],
    ]);
    expect(screen.getByText("Kimi Code is not installed.")).toBeTruthy();
    expect(screen.getByText(/Codex can't ask before it changes a file/)).toBeTruthy();
  });
});
