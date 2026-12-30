// @vitest-environment jsdom
/** A research that looks things up, and a build, started in the whole window. */
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Handlers } from "../../dev/mock-tools";
import type { Handoff } from "../../lib/commands/handoffs";
import type { Notebook } from "../../lib/contracts";
import { core, fillWindow, harbour, layOut, lights } from "../shell/fake-core";

const store = vi.hoisted(() => ({ handlers: {} as Record<string, (args: never) => unknown> }));
vi.mock("../../lib/ipc", async (original) => {
  const base = await (await import("../shell/fake-core")).fakeIpc(original as never);
  return {
    ...base,
    call: async (command: string, args: never) => {
      const own = store.handlers[command];
      if (!own || core.refuse[command]) return base.call(command, args);
      core.calls.push({ command, args });
      return structuredClone(await own(structuredClone(args)));
    },
  };
});

const { default: App } = await import("../../App");
const { notebookHandlers } = await import("../../dev/mock-notebook");
const { researchHandlers } = await import("../../dev/mock-research");
await Promise.all([
  import("../conversation/Conversation"),
  import("../notebook/Notebook"),
  import("../notebook/editor/PageEditor"),
  import("../research/Research"),
  import("../research/Side"),
  import("./build"),
  import("./inquiry"),
]);
const { closeWorkspace, openWorkspace, session, setSession } = await import("../../lib/app-state");
const { dismissToast } = await import("../../ui");
const { handoffs, setHandoffs } = await import("./state");
const { clearQuestion, flushQuestion } = await import("../research/question");
const { goHome } = await import("../research/place");

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 8_000 });

const ENGINE = "https://find.example/?q=%s";
const PLAN =
  "**The sill in a storm**\n\nCover: teal, wave\n\nI look for what moves the water.\n\n- Search: storm surge";
const text = (words: string) => ({
  ...{ id: "c", tabId: "", scope: "page" },
  source: { url: "https://a.example/surge", title: "Storm surge", capturedAt: 1 },
  blocks: [{ id: "p1", kind: "paragraph", level: null, text: words }],
  ...{ characters: words.length, omitted: { truncated: false, frames: 0, fields: 0 } },
});
const saved = new Map<string, Handoff>();
const last = () => handoffs.at(-1) as Handoff;
const talk = () => last().threadId ?? "";
const sent = () => core.named("ask_start") as unknown as { text: string; prompt: string }[];
const button = (name: string | RegExp) => screen.findByRole("button", { name });

async function open(layout: "browse" | "research") {
  const books: Handlers = notebookHandlers(["elsewhere", "nowhere"]);
  store.handlers = {
    ...books,
    ...researchHandlers(["elsewhere", "nowhere"], books),
    settings_load: () => ({
      ...{ theme: "light", greeting: "plain", shortcuts: [], pinnedSites: [], searchUrl: ENGINE },
      ai: core.ai,
    }),
    handoff_list: () => [...saved.values()],
    handoff_save: ({ item }: { item: Handoff }) => void saved.set(item.id, item),
    lookup_search: () => [{ url: "https://a.example/surge", title: "Storm surge" }],
    lookup_read: () => text("Wind pushes the water up. ".repeat(40)),
  } as typeof store.handlers;
  render(() => <App panes={{}} />);
  await waitFor(() => expect(core.named("settings_load").length).toBeGreaterThan(0));
  await openWorkspace(harbour);
  for (const tab of core.tabs.filter((t) => t.workspaceId === harbour.id)) core.load(tab.id);
  setSession("layout", layout);
}
async function lookItUp(words: string) {
  const box = await screen.findByRole("textbox", { name: "Your question" });
  fireEvent.input(box, { target: { value: words } });
  // A question by itself is looked up, without anything to switch on.
  expect((await button("Search the web")).getAttribute("aria-pressed")).toBe("true");
  await waitFor(async () =>
    expect((await button("Start research")).hasAttribute("disabled")).toBe(false),
  );
  fireEvent.click(await button("Start research"));
  await waitFor(() => expect(sent()).toHaveLength(1));
}

beforeEach(() => {
  core.reset();
  saved.clear();
  setHandoffs([]);
  localStorage.clear();
  fillWindow(1536);
  layOut(() => 0);
});
afterEach(async () => {
  goHome();
  clearQuestion();
  await flushQuestion();
  dismissToast();
  cleanup();
  setSession("layout", "browse");
  await closeWorkspace();
});

describe("a research that an agent asks for while it builds", () => {
  const ask = (question: string) =>
    core.emit("research:asked", { id: "a1", workspaceId: harbour.id, question });
  const answers = () => core.named("research_asked");

  it("runs like any other and gives the agent its number", async () => {
    await open("browse");
    ask("How high does a storm surge get?");
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(last()).toMatchObject({ kind: "research", workspaceId: harbour.id, state: "working" });
    expect(answers()[0]).toEqual({ id: "a1", handoffId: last().id, problem: null });
    // It never takes the person away from where they are.
    expect(session.layout).toBe("browse");
  });

  it("says why it could not begin", async () => {
    await open("browse");
    const before = handoffs.length;
    core.refuse.research_create = "The disk is full.";
    ask("How high does a storm surge get?");
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toEqual({ id: "a1", handoffId: null, problem: "The disk is full." });
    expect(handoffs).toHaveLength(before);
    delete core.refuse.research_create;
  });
});

describe("a research from its home", () => {
  it("resumes with the plan's own attachments after another message", async () => {
    await open("research");
    await lookItUp("What causes a storm surge?");
    core.answer(talk(), "Which storm?");
    await waitFor(() => expect(last().state).toBe("failed"));
    const runs = core.entry(talk()).runs;
    const plan = runs[0];
    if (!plan) throw new Error("Missing plan");
    const note = (content: string) => ({
      kind: "note" as const,
      id: content,
      title: content,
      content,
      sources: [],
    });
    plan.context = [note("Original source")];
    runs.push({ ...plan, id: "later", context: [note("Private later note")] });
    // A restored handoff has no in-memory attachments.
    setHandoffs(0, "id", "restored");
    fireEvent.click(await button("Try again"));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]?.prompt).not.toContain("Private later note");
    expect(sent()[1]?.prompt).toContain("Original source");
  });

  it("tries the pages again when none could be read", async () => {
    await open("research");
    core.refuse.lookup_read = "Offline.";
    await lookItUp("What causes a storm surge?");
    core.answer(talk(), PLAN);
    await waitFor(() => expect(last().state).toBe("failed"));
    delete core.refuse.lookup_read;
    fireEvent.click(await button("Try again"));
    await waitFor(() => expect(core.named("lookup_read")).toHaveLength(2));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(core.named("lookup_search")).toHaveLength(1);
  });

  it("searches, reads and writes a page with sources", async () => {
    await open("research");
    await lookItUp("Why does the sill dry later in a storm?");
    expect(sent()[0]?.text).toBe("Why does the sill dry later in a storm?");
    expect(sent()[0]?.prompt).toContain("only plan the searches");
    core.answer(talk(), PLAN);
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(core.named("lookup_search")).toEqual([
      { address: "https://find.example/?q=storm%20surge" },
    ]);
    expect(sent()[1]?.prompt).toContain("Wind pushes the water up.");
    core.answer(talk(), "The wind holds the water up [S1.p1].");
    await waitFor(() => expect(last().state).toBe("done"));
    expect(last().detail).toMatchObject({ title: "The sill in a storm", problem: null });
    const notes = store.handlers.note_list?.({
      ...{ workspaceId: harbour.id, notebookId: null },
    } as never) as { id: string; body: string }[] | undefined;
    const page = notes?.find((n) => n.id === last().detail.noteId);
    if (notes?.length) expect(page?.body).toContain("The wind holds the water up");
    // The words of the person never leave as a search. Only those of the plan do.
    expect(JSON.stringify(core.named("lookup_search"))).not.toContain("sill");
    await screen.findByText("Written from 1 source");
    // The assistant named it and chose its cover, and what it wrote is there to be read.
    const books = store.handlers.notebook_list as unknown as (at: object) => Notebook[];
    const [book] = books({ workspaceId: harbour.id });
    expect(book).toMatchObject({ title: "The sill in a storm", color: "teal", symbol: "wave" });
    await screen.findByRole("article", { name: "What Nagi found out" });
    expect(await button("Look further")).toBeTruthy();
  });

  it("says so when the search engine cannot be reached, and starts there again", async () => {
    await open("research");
    core.refuse.lookup_search = "Offline.";
    vi.spyOn(console, "error").mockImplementation(() => {});
    await lookItUp("Why does the sill dry later in a storm?");
    core.answer(talk(), PLAN);
    await waitFor(() => expect(last().state).toBe("failed"));
    await screen.findAllByText(/The search engine could not be reached/);
    delete core.refuse.lookup_search;
    fireEvent.click(await button("Try again"));
    await waitFor(() => expect(sent()).toHaveLength(2));
    // It goes on with the plan it had.
    expect(sent()[1]?.prompt).toContain("What you write now is the research itself");
  });

  it("asks another engine when the person's own finds nothing", async () => {
    await open("research");
    store.handlers.lookup_search = (({ address }: { address: string }) =>
      address.startsWith("https://search.brave.com/")
        ? [{ url: "https://a.example/surge", title: "Storm surge" }]
        : []) as (args: never) => unknown;
    await lookItUp("Why does the sill dry later in a storm?");
    core.answer(talk(), PLAN);
    await waitFor(() => expect(sent()).toHaveLength(2));
    const asked = core.named("lookup_search") as unknown as { address: string }[];
    expect(asked.map((a) => new URL(a.address).host)).toEqual([
      "find.example",
      "duckduckgo.com",
      "search.brave.com",
    ]);
  });

  it("asks back when it is not clear what to look for", async () => {
    await open("research");
    await lookItUp("that thing");
    core.answer(talk(), "Which harbour do you mean?");
    await waitFor(() => expect(last().state).toBe("failed"));
    expect(last().detail.problem).toBe("Which harbour do you mean?");
    expect(core.named("lookup_search")).toHaveLength(0);
  });

  it("stops when it is told to, and searches nothing more", async () => {
    await open("research");
    await lookItUp("Why does the sill dry later in a storm?");
    fireEvent.click(await button("Stop"));
    await waitFor(() => expect(last().state).toBe("stopped"));
    expect(core.named("agent_cancel")).toHaveLength(1);
    core.answer(talk(), PLAN);
    await new Promise((done) => setTimeout(done, 100));
    expect(core.named("lookup_search")).toHaveLength(0);
    await button("Go on");
  });
});

describe("a message in Browse", () => {
  const say = async (words: string) => {
    const box = await screen.findByRole("textbox", { name: "Ask a question" });
    fireEvent.input(box, { target: { value: words } });
    return box;
  };

  const pair =
    "hey start a build where its like a test html file and also start a small research on frogs";
  const brief = ({ kind }: { kind: string }) =>
    kind === "build"
      ? { kind, title: "Test page", prompt: "I want a test HTML file." }
      : { kind, title: "Frogs", prompt: "I want a short study of frogs." };
  async function readyPair() {
    await open("browse");
    setSession("panels", "browse", "rightPanel", "agent");
    store.handlers.agent_prompts = brief;
    const box = await say(pair);
    await screen.findByText("Send starts a build and a research");
    await waitFor(async () => expect((await button("Send")).hasAttribute("disabled")).toBe(false));
    return box;
  }

  it("writes isolated briefs and starts both conversations without waiting for a report", async () => {
    const box = await readyPair();
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(core.named("agent_start")).toHaveLength(1));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(core.named("agent_prompts")).toEqual([
      expect.objectContaining({ kind: "research", words: "start a small research on frogs" }),
      expect.objectContaining({
        kind: "build",
        words: "hey start a build where its like a test html file",
      }),
    ]);
    expect(sent()[0]?.text).toBe("I want a short study of frogs.");
    expect(core.named("agent_start")[0]).toMatchObject({
      text: "I want a test HTML file.",
      prompt: expect.stringContaining("Research is already running"),
    });
    expect(handoffs).toHaveLength(2);
    expect(handoffs[0]?.threadId).not.toBe(handoffs[1]?.threadId);
    const research = handoffs.find((h) => h.kind === "research");
    core.answer(research?.threadId ?? "", PLAN);
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(research?.detail.title).toBe("Frogs");
    expect(screen.getAllByText("What it was asked")).toHaveLength(2);
  });

  it("sends edited and restored prompts without writing again", async () => {
    await readyPair();
    fireEvent.click(await button("See what goes along"));
    const sheet = within(
      await screen.findByRole("dialog", { name: "Start a build and a research" }),
    );
    const build = await sheet.findByDisplayValue("I want a test HTML file.");
    fireEvent.input(build, { target: { value: "Make one file." } });
    fireEvent.click(sheet.getByRole("button", { name: "Use my words" }));
    fireEvent.click(sheet.getByRole("button", { name: "Start both" }));
    await waitFor(() => expect(core.named("agent_start")).toHaveLength(1));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(core.named("agent_start")[0]).toMatchObject({ text: "Make one file." });
    expect(sent()[0]?.text).toBe("start a small research on frogs");
    expect(core.named("agent_prompts")).toHaveLength(2);
  });

  it("stops a pending build and ignores its late prompt", async () => {
    const box = await readyPair();
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    store.handlers.agent_prompts = async (args: { kind: string }) => {
      if (args.kind === "build") await wait;
      return brief(args);
    };
    fireEvent.keyDown(box, { key: "Enter" });
    const card = within(await screen.findByRole("region", { name: /^Build: / }));
    fireEvent.click(await card.findByRole("button", { name: "Stop" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    finish();
    await wait;
    expect(core.named("agent_start")).toHaveLength(0);
    expect(handoffs).toHaveLength(1);
  });

  it("returns only the failed part on a partial start", async () => {
    const box = await readyPair();
    core.refuse.agent_start = "No room.";
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() =>
      expect((box as HTMLTextAreaElement).value).toBe(
        "hey start a build where its like a test html file",
      ),
    );
    await waitFor(() => expect(sent()).toHaveLength(1));
    delete core.refuse.agent_start;
  });

  it("starts a research, and says so before it is sent", async () => {
    await open("browse");
    setSession("panels", "browse", "rightPanel", "agent");
    const box = await say("what is a build");
    expect(screen.queryByRole("group", { name: "What Send does" })).toBeNull();
    await say("start a research about storm surges");
    await screen.findByText("Send starts a research");
    await waitFor(async () => expect((await button("Send")).hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(last()).toMatchObject({ kind: "research", state: "working" });
    // The person stays where they are.
    expect(session.layout).toBe("browse");
    await screen.findByRole("region", { name: /^Research: / });
  });

  it("is answered in the conversation, which knows it from then on", async () => {
    await open("browse");
    setSession("panels", "browse", "rightPanel", "agent");
    const box = await say("research storm surges");
    await screen.findByText("Send starts a research");
    await waitFor(async () => expect((await button("Send")).hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(sent()).toHaveLength(1));
    core.answer(talk(), PLAN);
    await waitFor(() => expect(sent()).toHaveLength(2));
    core.answer(
      talk(),
      "The wind holds the water up [S1.p1].\n\n## The sill dries later\n\nAt length.",
    );
    const card = await screen.findByRole("region", { name: "Research: The sill in a storm" });
    await within(card).findByText(/The wind holds the water up/);
    // The case it makes is for Research. The card has the answer and the way there.
    expect(within(card).queryByText("At length.")).toBeNull();
    expect(within(card).getByRole("button", { name: "Read all of it" })).toBeTruthy();
    // It is on screen, so nothing says that it is finished, and it counts as read.
    await waitFor(() =>
      expect(core.named("thread_mark")).toContainEqual({ threadId: talk(), mark: "seen" }),
    );
    await new Promise((done) => setTimeout(done, 400));
    expect(screen.queryByText(/^Finished: /)).toBeNull();
    // A build that is asked for now goes by it, and so does the next question.
    await say("build me a tide clock app");
    // The line names what comes along beside the words, also when nobody looks at the sheet.
    await button("This conversation and 1 research");
    fireEvent.click(await button("See what goes along"));
    const sheet = await screen.findByRole("dialog", { name: "Start a build" });
    expect(within(sheet).getAllByText("The sill in a storm").length).toBeGreaterThan(0);
    fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    await say("So when is it dry?");
    await waitFor(async () => expect((await button("Send")).hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(sent()).toHaveLength(3));
    expect(sent()[2]?.prompt).toContain("The wind holds the water up");
    expect(sent()[2]?.prompt).toContain("At length.");
  });

  it("takes only what was in the draft when Send was pressed", async () => {
    const { patchDraft, draft, takeMessage } = await import("../conversation/state");
    await open("browse");
    setSession("panels", "browse", "rightPanel", "agent");
    await say("start a research about storms");
    const taking = takeMessage();
    patchDraft({ text: "A later private message" });
    expect((await taking).draft.text).toBe("start a research about storms");
    expect(draft().text).toBe("A later private message");
  });

  it("leaves out earlier messages removed from the draft", async () => {
    const { removeContext, runs } = await import("../conversation/state");
    await open("browse");
    setSession("panels", "browse", "rightPanel", "agent");
    const box = await say("Private question");
    await waitFor(async () => expect((await button("Send")).hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(runs()).toHaveLength(1));
    const first = runs()[0];
    if (!first) throw new Error("Missing question");
    core.answer(first.threadId ?? "", "Private answer");
    await waitFor(() => expect(runs()[0]?.state).toBe("done"));
    removeContext(first.id);
    await say("start a research from this conversation about storms");
    await screen.findByText("Send starts a research");
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]?.prompt).not.toContain("Private answer");
  });

  it("shows draft attachments and lets the person remove them before handing over", async () => {
    const { addContext } = await import("../conversation/state");
    await open("browse");
    setSession("panels", "browse", "rightPanel", "agent");
    const box = await say("start a research about storm surges");
    addContext({
      kind: "note",
      id: "mine",
      title: "My note",
      content: "Private words",
      sources: [],
    });
    fireEvent.click(await button("Leave out My note"));
    await waitFor(async () => expect((await button("Send")).hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]?.prompt).not.toContain("Private words");
  });

  it("only asks when that is what the person wants", async () => {
    await open("browse");
    setSession("panels", "browse", "rightPanel", "agent");
    const box = await say("start a build of a tide clock");
    await screen.findByText(/^Send starts a build/);
    fireEvent.click(await button("Just ask instead"));
    await waitFor(() => expect(screen.queryByText(/^Send starts a build/)).toBeNull());
    // It stays so once the message is saved, which gives the conversation an id.
    await waitFor(() => expect(core.named("thread_create")).toHaveLength(1));
    await waitFor(async () => expect((await button("Send")).hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(handoffs).toHaveLength(0);
    expect(core.named("agent_start")).toHaveLength(0);
  });

  it("shows what goes along, and starts it as it was changed", async () => {
    const { addContext } = await import("../conversation/state");
    await open("browse");
    setSession("panels", "browse", "rightPanel", "agent");
    const box = await say("build me a tide clock app");
    const note = (id: string, title: string, content: string) =>
      addContext({ kind: "note", id, title, content, sources: [] });
    note("n1", "Tide times", "High at noon");
    note("n2", "Diary", "Private words");
    fireEvent.click(await button("See what goes along"));
    const sheet = within(await screen.findByRole("dialog", { name: "Start a build" }));
    fireEvent.input(sheet.getByRole("textbox", { name: "What to build" }), {
      target: { value: "Build a big tide clock" },
    });
    fireEvent.click(sheet.getByRole("button", { name: "Leave out Diary" }));
    fireEvent.click(sheet.getByRole("button", { name: /^Tide times/ }));
    fireEvent.input(sheet.getByRole("textbox", { name: "The words of Tide times" }), {
      target: { value: "High at one" },
    });
    expect(sheet.getByText(/High at one/, { selector: "pre" }).textContent).not.toContain(
      "Private words",
    );
    expect(core.named("agent_start")).toHaveLength(0);
    await waitFor(() => expect(sheet.queryByText("Writing the prompt")).toBeNull());
    fireEvent.click(sheet.getByRole("button", { name: "Start building" }));
    await waitFor(() => expect(core.named("agent_start")).toHaveLength(1));
    const { text, prompt } = core.named("agent_start")[0] as unknown as {
      text: string;
      prompt: string;
    };
    expect(text).toBe("Build a big tide clock");
    expect(prompt).toContain("High at one");
    expect(prompt).not.toMatch(/High at noon|Private words/);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((box as HTMLTextAreaElement).value).toBe("");
  });

  it("makes the project for a build by itself, once, also when the build fails first", async () => {
    await open("browse");
    setSession("panels", "browse", "rightPanel", "agent");
    const made = { ...harbour, id: "made", name: "Tide clock app", trusted: true };
    let count = 0;
    store.handlers = {
      ...store.handlers,
      project_new: () => {
        count += 1;
        return made;
      },
    } as typeof store.handlers;
    core.refuse.agent_start = "The disk is full.";
    await say("build me a tide clock app");
    fireEvent.click(await button("See what goes along"));
    const sheet = within(await screen.findByRole("dialog", { name: "Start a build" }));
    fireEvent.change(sheet.getByRole("combobox", { name: "Build in" }), { target: { value: "" } });
    const name = sheet.getByRole("textbox", { name: "Name of the new project" });
    expect((name as HTMLInputElement).value).toBe("Tide clock app");
    await waitFor(() => expect(sheet.queryByText("Writing the prompt")).toBeNull());
    fireEvent.click(sheet.getByRole("button", { name: "Start building" }));
    expect((await sheet.findByRole("alert")).textContent).toBe("The disk is full.");
    delete core.refuse.agent_start;
    fireEvent.click(sheet.getByRole("button", { name: "Start building" }));
    await waitFor(() => expect(last()).toMatchObject({ kind: "build", workspaceId: "made" }));
    expect(count).toBe(1);
  });

  it("researches first and then builds from what was written", async () => {
    await open("browse");
    setSession("panels", "browse", "rightPanel", "agent");
    const box = await say("research storm surges, then build me a tide clock app");
    await screen.findByText("Send starts a research, then a build");
    await waitFor(async () => expect((await button("Send")).hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(sent()).toHaveLength(1));
    const { id, threadId } = last();
    expect(core.named("agent_start")).toHaveLength(0);
    core.answer(threadId ?? "", "**Storm surges**\n\n- Search: storm surge");
    await waitFor(() => expect(sent()).toHaveLength(2), { timeout: 5000 });
    core.answer(threadId ?? "", "Wind pushes the water up [S1.p1].");
    await waitFor(() => expect(core.named("agent_start")).toHaveLength(1), { timeout: 5000 });
    const { text, prompt } = core.named("agent_start")[0] as unknown as {
      text: string;
      prompt: string;
    };
    expect(text).toBe("build me a tide clock app");
    expect(prompt).toContain("Wind pushes the water up");
    await waitFor(() => expect(last().kind).toBe("build"));
    await waitFor(() =>
      expect(handoffs.find((h) => h.id === id)?.detail.next?.startedId).toBe(last().id),
    );
  });

  it("builds only in a project that is trusted", async () => {
    const trusted = harbour.trusted;
    harbour.trusted = false;
    try {
      await open("browse");
      setSession("panels", "browse", "rightPanel", "agent");
      await say("start a build of a tide clock");
      await screen.findByText(/Trust the project first/);
      expect((await button("Send")).hasAttribute("disabled")).toBe(true);
      expect(core.named("agent_start")).toHaveLength(0);
    } finally {
      harbour.trusted = trusted;
    }
    expect(lights.id).not.toBe(harbour.id);
  });

  it("keeps a started build when its progress card cannot be saved", async () => {
    await open("browse");
    setSession("panels", "browse", "rightPanel", "agent");
    core.refuse.handoff_save = "Storage full.";
    const box = await say("start a build of a tide clock");
    await waitFor(async () => expect((await button("Send")).hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByText(/The build started/);
    expect(core.named("agent_start")).toHaveLength(1);
    expect(core.named("thread_delete")).toHaveLength(0);
    expect((box as HTMLTextAreaElement).value).toBe("");
  });
});
