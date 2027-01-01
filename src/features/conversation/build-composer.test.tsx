// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageQueue } from "../../lib/commands/build";
import type { AgentProvider, Settings, ThreadContent, Workspace } from "../../lib/contracts";
import { AI, type Ai } from "../../lib/prefs/ai";
import { MenuHost } from "../../ui";
import { draft, note, run } from "./fixtures";

const core = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  threads: new Map<string, unknown>(),
  list: [] as unknown[],
  queue: { held: false, messages: [] as unknown[] },
  hears: new Map<string, (e: unknown) => void>(),
  fails: new Set<string>(),
  missing: new Set<string>(),
}));
vi.mock("../../lib/ipc", async (original) => {
  const real = await original<typeof import("../../lib/ipc")>();
  return {
    ...real,
    on: async (name: string, hear: (e: unknown) => void) => {
      core.hears.set(name, hear);
      return () => {};
    },
    call: async (name: string, args: Record<string, unknown> = {}) => {
      core.calls.push([name, structuredClone(args)]);
      if (core.fails.has(name)) throw new real.AppError("invalid", `${name} was refused.`);
      if (core.missing.has(name)) {
        throw new real.AppError("internal", `Command ${name} not found`);
      }
      if (name === "thread_open") return structuredClone(core.threads.get(args.threadId as string));
      if (name === "thread_list") return core.list;
      if (name === "thread_create") return { ...thread, id: "made" };
      if (name === "agent_start" || name === "ask_start") return "r9";
      if (name === "files_find") return ["src/", "src/tide.ts", "test/tide.test.ts"];
      if (name === "upload_keep") return { id: `kept-${args.name}`, bytes: 3 };
      if (name === "git_branches") return branches;
      if (name.startsWith("queue_")) return structuredClone(core.queue);
      return null;
    },
  };
});
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

Element.prototype.scrollTo = () => {};

const { setSession, setWorkspace, setWorkspaces, workspaces, setSettings, session } = await import(
  "../../lib/app-state"
);
const state = await import("./state");
const { Conversation } = await import("./Conversation");
const { Composer } = await import("./Composer");
const { placeNow } = await import("./place");
const { onPages, shell } = await import("./page");

const thread = { id: "a", workspaceId: "w1", title: "A", temporary: false, origin: "build" };
const branch = (name: string, patch = {}) => ({
  ...{ name, current: false, remote: false, usedIn: null, at: 1 },
  ...patch,
});
const branches = [
  branch("main", { current: true }),
  branch("fix"),
  branch("old", { usedIn: "C:/o" }),
];
const provider = (id: AgentProvider["id"], patch: Partial<AgentProvider> = {}): AgentProvider => ({
  ...{ id, name: id[0]?.toUpperCase() + id.slice(1), available: true, version: "1", reason: null },
  ...{ readingReason: null, helpersReason: null, asksEdits: true, efforts: ["low", "high"] },
  models: [
    { id: "big", name: "Big", efforts: ["low", "high"] },
    { id: "small", name: "Small", efforts: [] },
  ],
  ...patch,
});
const prefer = (ai: Partial<Ai>) => setSettings({ ai: { ...AI, ...ai } } as Settings);
const waiting = (id: string, text: string) => ({
  ...{ id, threadId: "a", text, context: [], mode: "build", queuedAt: 1 },
});
const queued = (...messages: ReturnType<typeof waiting>[]): MessageQueue =>
  ({ held: false, messages }) as MessageQueue;

const open = async (patch: Partial<ThreadContent> = {}) => {
  core.threads.set("a", {
    ...{ thread, draft: draft({ mode: "build" }), runs: [], helpers: [], ...patch },
  });
  await state.openThread("a");
  core.calls.length = 0;
};
const show = () =>
  render(() => (
    <>
      <Conversation
        {...{ compact: false, pageId: null, onOpenUrl: () => {}, onTrust: () => {} }}
        {...{ onSaveToNotebook: async () => true, onBuild: () => {}, onPreview: () => {} }}
      />
      <MenuHost />
    </>
  ));
const sent = (name: string) => core.calls.filter(([n]) => n === name).map(([, args]) => args);
const box = () =>
  screen.getByRole("textbox", { name: /What should change|Ask a question/ }) as HTMLTextAreaElement;
const type = (value: string) => {
  box().focus();
  fireEvent.input(box(), { target: { value } });
  box().setSelectionRange(value.length, value.length);
  fireEvent.input(box());
};
const press = (key: string, how: KeyboardEventInit = {}) =>
  fireEvent.keyDown(box(), { key, ...how });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const works = run("r1", { mode: "build", state: "running", threadId: "a", text: "Begin" });

beforeEach(async () => {
  core.threads.clear();
  for (const id of ["a", "made"]) {
    const fresh = { draft: draft({ mode: "build" }), runs: [], helpers: [] };
    core.threads.set(id, { thread: { ...thread, id }, ...fresh });
  }
  core.fails.clear();
  core.missing.clear();
  Object.assign(core, { list: [], queue: queued() });
  const here = { id: "w1", name: "Tides", path: "C:/t", trusted: true } as Workspace;
  setWorkspaces([here]);
  setWorkspace(here);
  setSession({ layout: "build", aside: [] });
  setSession("talks", "build", { provider: null, model: null, effort: null });
  prefer({});
  state.setProviders([
    provider("claude"),
    provider("codex", { asksEdits: false, helpersReason: "No." }),
    provider("kimi", { available: false, reason: "Kimi is not installed." }),
  ]);
  await state.showWorkspace();
  await state.newThread();
  core.calls.length = 0;
});
afterEach(cleanup);

describe("a new message to Build", () => {
  it("names the project and starts in its folder", async () => {
    show();
    expect(screen.getByRole("heading", { name: "What should change?" })).toBeTruthy();
    expect(button("Tides").getAttribute("aria-haspopup")).toBe("menu");
    expect(button("Where it works: Project folder")).toBeTruthy();
    type("Fix the bound");
    press("Enter");
    await waitFor(() => expect(sent("agent_start")[0]).toMatchObject({ text: "Fix the bound" }));
    // That is the usual place, so there is nothing to say about it.
    expect(sent("thread_set_place")).toEqual([]);
  });

  it("tells the core of another place before anything starts", async () => {
    show();
    type("Fix it");
    fireEvent.click(button(/^Where it works/));
    fireEvent.click(button(/^New worktree/));
    await waitFor(() => fireEvent.click(button(/^Branch to start from/)));
    fireEvent.click(button("fix"));
    expect(document.activeElement).toBe(box());
    press("Enter");
    await waitFor(() => expect(sent("agent_start")).toHaveLength(1));
    expect(sent("thread_set_place")).toEqual([
      { threadId: "made", place: { kind: "worktree", branch: null, base: "fix", path: null } },
    ]);
    const order = core.calls.map(([name]) => name);
    expect(order.indexOf("thread_set_place")).toBeLessThan(order.indexOf("agent_start"));
  });

  it("does not start in the wrong place, and keeps the words", async () => {
    core.fails.add("thread_set_place");
    show();
    type("Fix it");
    fireEvent.click(button(/^Where it works/));
    fireEvent.click(button(/^Nagi's copy/));
    press("Enter");
    expect(await screen.findByText("thread_set_place was refused.")).toBeTruthy();
    expect(sent("agent_start")).toEqual([]);
    expect(box().value).toBe("Fix it");
  });

  it("builds in the copy with a core that knows nothing else", async () => {
    core.missing.add("thread_set_place");
    show();
    type("Fix it");
    fireEvent.click(button(/^Where it works/));
    fireEvent.click(button(/^New worktree/));
    press("Enter");
    await waitFor(() => expect(sent("thread_set_place")).toHaveLength(1));
    expect(sent("agent_start")).toEqual([]);
    fireEvent.click(button(/^Where it works/));
    fireEvent.click(button(/^Nagi's copy/));
    press("Enter");
    await waitFor(() => expect(sent("agent_start")).toHaveLength(1));
  });

  it("starts in Nagi's copy with words from outside", () => {
    state.patchDraft({ attachments: [note("n", "From the web")] });
    expect(placeNow()).toEqual({ kind: "copy" });
  });

  it("switches the branch, creates one, and says why it can't", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Branch: main" }));
    expect((button(/^old/) as HTMLButtonElement).disabled).toBe(true);
    const find = screen.getByRole("textbox", { name: "Find or create a branch" });
    core.fails.add("git_switch");
    fireEvent.input(find, { target: { value: "tides" } });
    fireEvent.click(button("Create tides"));
    expect(await screen.findByText("git_switch was refused.")).toBeTruthy();
    expect(sent("git_switch")).toMatchObject([{ branch: "tides", create: true }]);
  });

  it("begins with Ctrl+Enter in the background, and the next one can be written", async () => {
    show();
    type("Fix it");
    core.threads.set("made", {
      ...{ thread: { ...thread, id: "made" }, draft: draft({ mode: "build" }) },
      ...{ runs: [run("r9", { ...works, id: "r9" })], helpers: [] },
    });
    press("Enter", { ctrlKey: true });
    await waitFor(() => expect(sent("agent_start")).toHaveLength(1));
    await waitFor(() => expect(state.runs()).toEqual([]));
    expect(box().value).toBe("");
  });

  it("sends with Ctrl+Enter alone when the settings say so", async () => {
    prefer({ sendWith: "ctrl" });
    show();
    type("Fix it");
    press("Enter");
    expect(sent("agent_start")).toEqual([]);
    press("Enter", { ctrlKey: true });
    await waitFor(() => expect(sent("agent_start")).toHaveLength(1));
  });
});

describe("while a build works", () => {
  it("lets the message wait, and reaches the build with Ctrl", async () => {
    await open({ runs: [works] });
    show();
    core.queue = queued(waiting("q1", "Then test it"));
    type("Then test it");
    press("Enter");
    await waitFor(() =>
      expect(sent("queue_add")).toEqual([
        { threadId: "a", text: "Then test it", context: [], mode: "build" },
      ]),
    );
    expect(box().value).toBe("");
    expect(await screen.findByText("Then test it")).toBeTruthy();
    type("Use metres");
    await waitFor(() => expect((button("Send") as HTMLButtonElement).disabled).toBe(false));
    press("Enter", { ctrlKey: true });
    await waitFor(() =>
      expect(sent("run_steer")).toEqual([{ runId: "r1", text: "Use metres", context: [] }]),
    );
  });

  it("swaps the two when the settings say so, and waits when it can't be reached", async () => {
    prefer({ followUp: "steer" });
    core.fails.add("run_steer");
    await open({ runs: [works] });
    show();
    type("Use metres");
    press("Enter");
    await waitFor(() => expect(sent("queue_add")).toHaveLength(1));
    expect(sent("run_steer")).toHaveLength(1);
  });

  it("gives the message back when it could not be kept", async () => {
    core.fails.add("queue_add");
    await open({ runs: [works] });
    show();
    type("Then test it");
    press("Enter");
    expect(await screen.findByText("queue_add was refused.")).toBeTruthy();
    expect(box().value).toBe("Then test it");
  });

  it("stops with the button, and with Escape in an empty box", async () => {
    await open({ runs: [works] });
    show();
    const stop = button("Stop") as HTMLButtonElement;
    // Not with the second half of a double click on Send.
    expect(stop.disabled).toBe(true);
    await waitFor(() => expect(stop.disabled).toBe(false));
    type("words");
    press("Escape");
    expect(sent("agent_cancel")).toEqual([]);
    type("");
    press("Escape");
    expect(sent("agent_cancel")).toEqual([{ runId: "r1" }]);
  });

  it("takes the words as a no to what is asked", async () => {
    const asks = { requestId: "q", name: "Bash", detail: "rm", askedAt: 1, answer: null };
    await open({ runs: [{ ...works, state: "waiting", approvals: [asks] } as typeof works] });
    show();
    expect(box().placeholder).toBe("Say what to do instead, or answer above");
    type("Use the test folder");
    press("Enter");
    await waitFor(() =>
      expect(sent("agent_respond")).toEqual([
        { runId: "r1", requestId: "q", allow: false, said: "Use the test folder" },
      ]),
    );
    expect(sent("queue_add")).toEqual([]);
    expect(box().value).toBe("");
  });
});

describe("waiting messages", () => {
  const few = [1, 2, 3, 4].map((n) => waiting(`q${n}`, `Message ${n}`));

  it("can be sent now, changed and removed, and the rest folds", async () => {
    core.queue = queued(...few);
    await open({ runs: [works] });
    show();
    const list = await screen.findByRole("region", { name: "Waiting messages" });
    expect(within(list).queryByText("Message 4")).toBeNull();
    fireEvent.click(button("Show 1 more"));
    expect(within(list).getByText("Message 4")).toBeTruthy();
    state.patchDraft({ text: "Being written" });
    fireEvent.click(within(list).getAllByRole("button", { name: "Edit" })[1] as HTMLElement);
    const edit = screen.getByRole("textbox", { name: "Waiting message" });
    fireEvent.input(edit, { target: { value: "Message two" } });
    fireEvent.keyDown(edit, { key: "Enter" });
    await waitFor(() =>
      expect(sent("queue_edit")).toEqual([{ id: "q2", text: "Message two", context: [] }]),
    );
    expect(box().value).toBe("Being written");
    await waitFor(() =>
      expect(within(list).getAllByRole("button", { name: "Edit" })).toHaveLength(4),
    );
    fireEvent.click(within(list).getAllByRole("button", { name: "Send now" })[2] as HTMLElement);
    await waitFor(() => expect(sent("queue_send_now")).toEqual([{ id: "q3" }]));
    fireEvent.click(within(list).getAllByRole("button", { name: "Remove" })[0] as HTMLElement);
    await waitFor(() => expect(sent("queue_remove")).toEqual([{ id: "q1" }]));
  });

  it("go before one that is written between two builds", async () => {
    core.queue = queued(...few.slice(0, 1));
    await open({ runs: [{ ...works, state: "done" }] });
    show();
    await screen.findByText("Message 1");
    type("And then this");
    press("Enter");
    await waitFor(() => expect(sent("queue_add")).toHaveLength(1));
    expect(sent("agent_start")).toEqual([]);
  });

  it("go on after a stop only when the person says so", async () => {
    core.queue = { ...queued(...few.slice(0, 1)), held: true };
    await open({ runs: [{ ...works, state: "cancelled" }] });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Go on" }));
    await waitFor(() => expect(sent("queue_hold")).toEqual([{ threadId: "a", held: false }]));
  });

  it("follow the core, and the keys of the box", async () => {
    await open({ runs: [works] });
    show();
    core.queue = queued(...few);
    core.hears.get("queue:changed")?.({ threadId: "a" });
    await screen.findByText("Message 1");
    press("Enter", { ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(sent("queue_send_now")).toEqual([{ id: "q1" }]));
    fireEvent.click(button("Show 1 more"));
    press("ArrowUp", { altKey: true });
    const edit = screen.getByRole("textbox", { name: "Waiting message" }) as HTMLTextAreaElement;
    expect(edit.value).toBe("Message 4");
  });
});

describe("what goes along", () => {
  it("is named with @, stands in the text and leaves with it", async () => {
    show();
    type("See @ti");
    const names = await screen.findByRole("listbox", { name: "Files and conversations" });
    expect(within(names).getAllByRole("option")).toHaveLength(3);
    press("ArrowDown");
    press("Enter");
    expect(box().value).toBe("See @src/tide.ts ");
    expect(state.draft().attachments).toMatchObject([{ kind: "path", path: "src/tide.ts" }]);
    expect(document.querySelector("[data-named]")?.textContent).toBe("@src/tide.ts");
    expect(sent("agent_start")).toEqual([]);
    type("See @src/tid");
    expect(state.draft().attachments).toEqual([]);
  });

  it("can be another conversation", async () => {
    core.list = [{ id: "b", workspaceId: "w1", title: "Old talk" }];
    await state.refreshList();
    core.threads.set("b", {
      ...{ thread: { ...thread, id: "b" }, draft: draft(), helpers: [] },
      runs: [run("x", { text: "Why midnight?" })],
    });
    show();
    type("Like @old");
    fireEvent.click(await screen.findByRole("option", { name: /Old talk/ }));
    await waitFor(() =>
      expect(state.draft().attachments).toMatchObject([{ kind: "note", id: "thread:b" }]),
    );
    expect(box().value).toBe("Like @Old talk ");
    // It is the person's own, so the build still works in the project.
    expect(placeNow()).toEqual({ kind: "project" });
  });

  it("can be pasted pictures and long text", async () => {
    show();
    const paste = (files: File[], text = "") =>
      fireEvent.paste(box(), { clipboardData: { files, getData: () => text } });
    paste([new File(["abc"], "chart.png", { type: "image/png" })]);
    await screen.findByRole("button", { name: "Look at chart.png" });
    paste([], "x".repeat(33 * 1024));
    await screen.findByText("Pasted text.txt");
    expect(state.draft().attachments).toMatchObject([
      { kind: "image", id: "kept-chart.png", type: "image/png" },
      { kind: "upload", title: "Pasted text.txt" },
    ]);
    fireEvent.click(button("Remove chart.png"));
    expect(state.draft().attachments).toHaveLength(1);
  });

  it("keeps long text as words when files can't be kept", async () => {
    core.fails.add("upload_keep");
    show();
    fireEvent.paste(box(), {
      clipboardData: { files: [], getData: () => "y".repeat(33 * 1024) },
    });
    await waitFor(() => expect(state.draft().attachments).toMatchObject([{ kind: "note" }]));
  });

  it("can be dropped anywhere on the conversation", async () => {
    show();
    const files = [new File(["abc"], "list.csv", { type: "text/csv" })];
    const area = screen.getByRole("region", { name: "Messages" });
    fireEvent.drop(area, { dataTransfer: { files, types: ["Files"], getData: () => "" } });
    expect(await screen.findByText("list.csv")).toBeTruthy();
  });
});

describe("the keys of the box", () => {
  it("bring earlier messages back with what they named", async () => {
    const path = { kind: "path", id: "src", title: "src", path: "src", folder: true } as const;
    const said = run("r1", { mode: "build", threadId: "a", text: "Look at @src", context: [path] });
    await open({ runs: [run("r0", { threadId: "a", text: "First" }), said] });
    show();
    press("ArrowUp");
    expect(box().value).toBe("Look at @src");
    expect(state.draft().attachments).toEqual([path]);
    press("ArrowUp");
    expect(box().value).toBe("First");
    expect(state.draft().attachments).toEqual([]);
    press("ArrowDown");
    press("ArrowDown");
    expect(box().value).toBe("");
  });

  it("put a message aside with Ctrl+S and bring it back", () => {
    show();
    type("For later");
    press("s", { ctrlKey: true });
    expect(box().value).toBe("");
    expect(session.aside).toHaveLength(1);
    press("s", { ctrlKey: true });
    expect(box().value).toBe("For later");
    expect(session.aside).toHaveLength(0);
  });

  it("open the commands in a drawer, with the place among them", async () => {
    show();
    await screen.findByRole("button", { name: "Branch: main" });
    type("/place ");
    const list = screen.getByRole("listbox", { name: "Commands" });
    expect(within(list).getAllByRole("option")).toHaveLength(3);
    fireEvent.click(within(list).getByRole("option", { name: /Nagi's copy/ }));
    expect(placeNow()).toEqual({ kind: "copy" });
    expect(box().value).toBe("");
  });

  it("goes to the box with what is typed anywhere else", () => {
    show();
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document.body, { key: "a" });
    expect(document.activeElement).toBe(box());
  });
});

it("offers its words to the question that stands on it", async () => {
  await open({ runs: [works] });
  const takes = vi.fn(async (text: string) => text === "Both");
  render(() => (
    <Composer
      {...{ compact: false, pageId: null, onOpenUrl: () => {}, onTrust: () => {} }}
      drawer={<p>Which one?</p>}
      takesWords={takes}
    />
  ));
  expect(screen.getByText("Which one?")).toBeTruthy();
  type("Both");
  press("Enter");
  await waitFor(() => expect(box().value).toBe(""));
  expect(sent("queue_add")).toEqual([]);
  type("Then test it");
  press("Enter");
  await waitFor(() => expect(sent("queue_add")).toHaveLength(1));
});

it("takes the words along to another project", async () => {
  const other = { id: "w2", name: "Lamps", path: "C:/l", trusted: true } as Workspace;
  setWorkspaces([...workspaces(), other]);
  onPages({
    ...shell(),
    openProject: async (project) => {
      setWorkspace(project);
      await state.showWorkspace();
    },
  });
  show();
  type("Fade them in");
  fireEvent.click(button("Tides"));
  fireEvent.click(screen.getByText("Lamps"));
  await screen.findByRole("button", { name: "Lamps" });
  await waitFor(() => expect(box().value).toBe("Fade them in"));
});

describe("who builds", () => {
  it("is found by name, with how hard it thinks beside it", async () => {
    show();
    fireEvent.click(button(/^Model:/));
    const find = screen.getByRole("textbox", { name: "Find a model" });
    fireEvent.input(find, { target: { value: "codex big" } });
    fireEvent.keyDown(find, { key: "Enter" });
    expect([state.chosenProvider()?.id, state.chosenModel()]).toEqual(["codex", "big"]);
    expect(screen.queryByRole("dialog", { name: "Model" })).toBeNull();
    expect(document.activeElement).toBe(box());
    fireEvent.click(button(/^Model:/));
    fireEvent.click(button("High"));
    expect(state.chosenEffort()).toBe("high");
  });

  it("says why an assistant can't be used", () => {
    show();
    fireEvent.click(button(/^Model:/));
    fireEvent.click(button("Kimi"));
    expect(screen.getByText("Kimi is not installed.")).toBeTruthy();
  });

  it("keeps favourites", async () => {
    show();
    fireEvent.click(button(/^Model:/));
    fireEvent.click(button("Keep Big in the favourites"));
    await waitFor(() =>
      expect(JSON.stringify(sent("settings_save"))).toContain('"favourites":["claude/big"]'),
    );
  });
});

it("only asks when it is told so, until that is taken off", () => {
  show();
  fireEvent.click(button("Add to this message"));
  fireEvent.click(screen.getByText("Only ask, change nothing"));
  expect(state.draft().mode).toBe("ask");
  expect(screen.queryByRole("button", { name: /^Where it works/ })).toBeNull();
  fireEvent.click(button(/^Only asks/));
  expect(state.draft().mode).toBe("build");
});

it("answers the keys for the model, the effort, the place and what a build may do", async () => {
  const { composerKey } = await import("./composer-keys");
  show();
  state.choose({ provider: "claude", model: "big", effort: null });
  expect(composerKey("effort-more")).toBe(true);
  expect(state.chosenEffort()).toBe("high");
  composerKey("effort-less");
  expect(state.chosenEffort()).toBe("low");
  for (const [key, name] of [
    ["model", "Model"],
    ["permissions", "Permissions"],
    ["workspace", "Where it works"],
  ] as const) {
    expect(composerKey(key)).toBe(true);
    const sheet = await screen.findByRole("dialog", { name });
    fireEvent.keyDown(sheet, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name })).toBeNull());
  }
  state.choose({ provider: "claude", model: "small" });
  expect(composerKey("effort-more")).toBe(false);
});
