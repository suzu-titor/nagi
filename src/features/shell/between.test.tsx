// @vitest-environment jsdom
/** Conversations that go from one mode to another, in the whole window. */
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
import type { AgentRun, Origin } from "../../lib/contracts";
import { core, fillWindow, harbour, layOut, SILL, TIDES } from "./fake-core";

vi.mock("../../lib/ipc", async (original) =>
  (await import("./fake-core")).fakeIpc(original as never),
);

const { default: App } = await import("../../App");
await Promise.all([
  import("../conversation/Conversation"),
  import("../notebook/Notebook"),
  import("./StartResearch"),
]);
const { openWorkspace, session, setSession } = await import("../../lib/app-state");
const { dayOf } = await import("./RecentConversations");
const { draft, openThread, refreshList, threadId } = await import("../conversation/state");

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const page = (url: string, text: string, kind = "page") => ({
  ...{ kind, id: `c-${url}`, title: `About ${text}`, label: "S1", tabId: null },
  source: { url, title: `About ${text}`, capturedAt: 1 },
  blocks: [{ id: "p1", kind: "paragraph", level: null, text }],
  omitted: { truncated: false, frames: 0, fields: 0 },
});
const said = (threadId: string, patch: object = {}) =>
  ({
    ...{ id: `run-${threadId}`, threadId, workspaceId: "harbour", mode: "ask", state: "done" },
    ...{ text: "Why do tides differ?", context: [], earlier: [], target: null, seq: 0 },
    ...{ provider: "claude", model: null, message: null, approvals: [], review: "none" },
    transcript: [{ kind: "text", text: "Each harbour has its own delays." }],
    ...{ acceptedPaths: [], reported: false, queuedAt: 1, startedAt: 1, endedAt: 1, ...patch },
  }) as unknown as AgentRun;
function talk(title: string, origin: Origin | null, patch: object = {}): string {
  const { thread, runs } = core.thread("harbour", title, origin);
  runs.push(said(thread.id, patch));
  return thread.id;
}

async function open(width = 1440) {
  fillWindow(width);
  render(() => <App panes={{}} />);
  await waitFor(() => expect(core.named("settings_load")).toHaveLength(1));
  await openWorkspace(harbour);
  await screen.findByRole("button", { name: "More" });
  for (const tab of core.tabs.filter((t) => t.workspaceId === harbour.id)) core.load(tab.id);
}
/** Opens a conversation beside a page, with its panel. */
async function beside(id: string) {
  await refreshList();
  await openThread(id);
  const ask = screen.queryByRole("button", { name: "Ask Nagi" });
  if (!screen.queryByRole("button", { name: "More for this conversation" }) && ask)
    fireEvent.click(ask);
  await screen.findByRole("button", { name: "More for this conversation" });
}
const chooses = async (first: string, then?: string) => {
  fireEvent.click(button("More for this conversation"));
  fireEvent.click(await screen.findByRole("menuitem", { name: first }));
  if (then) fireEvent.click(await screen.findByRole("menuitem", { name: then }));
};

beforeEach(() => {
  core.reset();
  layOut(() => 0);
});
afterEach(async () => {
  cleanup();
  setSession("layout", "browse");
  const { closeWorkspace } = await import("../../lib/app-state");
  await closeWorkspace();
});

describe("a question beside a page", () => {
  it("is not in Build's list, is under All with Browse's sign, and is a question there", async () => {
    await open();
    const id = talk("Why tides differ", "browse");
    await openThread(id);
    fireEvent.click(screen.getByRole("radio", { name: "Build" }));
    await waitFor(() => expect(session.layout).toBe("build"));
    expect(threadId()).toBeNull();
    const list = () => screen.getByRole("navigation", { name: "Conversations" });
    await within(list()).findByText("No threads yet.");
    expect(within(list()).queryByRole("button", { name: "Why tides differ" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Projects and filters/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^All$/ }));
    const row = await within(list()).findByRole("button", { name: "Why tides differ" });
    expect(within(row).getByTitle("From Browse")).toBeTruthy();
    fireEvent.click(row);
    await waitFor(() => expect(threadId()).toBe(id));
    expect(draft().mode).toBe("ask");
    expect(screen.getByText("From Browse", { selector: "header *" })).toBeTruthy();
    expect(core.named("agent_start")).toEqual([]);
  });

  it("continues in Build without being filed there, and Browse comes back to it", async () => {
    await open();
    const id = talk("Why tides differ", "browse");
    await beside(id);
    await chooses("Continue in…", "Build");
    await waitFor(() => expect(session.layout).toBe("build"));
    await waitFor(() => expect(threadId()).toBe(id));
    expect(draft().mode).toBe("ask");
    expect(core.named("thread_set_origin")).toEqual([]);
    expect(session.talks.browse.threadId).toBe(id);
    expect(session.talks.build.threadId).toBeNull();
  });
});

describe("copying, moving and starting something from it", () => {
  it("copies to another mode, and links back", async () => {
    await open();
    const id = talk("Why tides differ", "browse");
    await beside(id);
    await chooses("Copy to…", "Research");
    fireEvent.click(await screen.findByRole("button", { name: "Open" }));
    await waitFor(() => expect(session.layout).toBe("research"));
    expect(core.named("thread_copy")).toEqual([
      { threadId: id, origin: "research", workspaceId: null },
    ]);
    await waitFor(() => expect(threadId()).not.toBe(id));
    const back = () => document.querySelector<HTMLButtonElement>(".cv-copied button");
    await waitFor(() => expect(back()?.textContent).toBe("Why tides differ"));
    expect(core.named("ask_start")).toEqual([]);
    // The line stands where the copied messages end.
    const last = [...document.querySelectorAll(".cv-run")].at(-1);
    expect(last?.nextElementSibling?.className).toBe("cv-copied");
    fireEvent.click(back() as HTMLButtonElement);
    await waitFor(() => expect(threadId()).toBe(id));
    expect(session.layout).toBe("research");
  });

  it("moves when asked, says so, and can be undone", async () => {
    await open();
    const id = talk("Why tides differ", "browse");
    await beside(id);
    await chooses("Move to…", "Research");
    await screen.findByText("Moved to Research");
    expect(core.entry(id).thread.origin).toBe("research");
    // It stays on screen until the person goes on.
    expect(threadId()).toBe(id);
    fireEvent.click(button("Undo"));
    await waitFor(() => expect(core.entry(id).thread.origin).toBe("browse"));
  });

  it("makes a research of its pages without reading anything again", async () => {
    await open();
    const context = [page(TIDES, "waves"), page(SILL, "the sill", "selection")];
    const id = talk("Why tides differ", "browse", { context });
    await beside(id);
    const read = core.named("browser_read").length;
    await chooses("Start research from this…");
    const dialog = within(await screen.findByRole("dialog", { name: "Start research from this" }));
    const kept = dialog.getByRole("list", { name: "Pages to keep" });
    expect(within(kept).getAllByRole("listitem")).toHaveLength(2);
    expect(core.named("research_create")).toEqual([]);
    fireEvent.click(dialog.getByRole("button", { name: "Start research" }));
    await waitFor(() => expect(core.named("research_set_thread")).toHaveLength(1));
    expect(core.named("research_create")[0]).toMatchObject({
      ...{ title: "Why tides differ", question: "Why do tides differ?" },
    });
    expect(core.named("research_source_add").map((a) => a.source)).toMatchObject([
      { kind: "page", url: TIDES, text: { blocks: [{ text: "waves" }] } },
      { kind: "selection", url: SILL, text: { blocks: [{ text: "the sill" }] } },
    ]);
    expect(core.named("research_set_thread")[0]).toMatchObject({ threadId: id });
    expect(core.named("browser_read")).toHaveLength(read);
  });

  it("makes a Build task of its own from the answer, after a look at what goes along", async () => {
    await open();
    const id = talk("Why tides differ", "browse");
    await beside(id);
    await chooses("Make a Build task");
    const sheet = within(await screen.findByRole("dialog", { name: "Start a build" }));
    expect(sheet.getByText(/Each harbour has its own delays/, { selector: "pre" })).toBeTruthy();
    expect(core.named("agent_start")).toEqual([]);
    fireEvent.click(sheet.getByRole("button", { name: "Start building" }));
    // It gets a conversation of its own, and this one stays as it is.
    await waitFor(() => expect(core.named("agent_start")).toHaveLength(1));
    expect(core.named("thread_create")).toEqual([{ workspaceId: "harbour", origin: "build" }]);
    expect(core.named("agent_start")[0]?.threadId).not.toBe(id);
  });
});

describe("the list under the name of a conversation", () => {
  it("is the history of this mode by day, finds the others, and shows them right there", async () => {
    await open();
    const id = talk("Why tides differ", "browse");
    talk("Another page", "browse");
    talk("Fix the bound", "build");
    talk("From before", null);
    await beside(id);
    fireEvent.click(button("Why tides differ"));
    const list = within(await screen.findByRole("dialog", { name: "Chat history" }));
    await list.findByRole("button", { name: "Another page" });
    expect(list.queryByRole("button", { name: "Fix the bound" })).toBeNull();
    expect(list.getByTitle("From before")).toBeTruthy();
    const field = list.getByRole("textbox", { name: "Search all chats" });
    fireEvent.input(field, { target: { value: "bound" } });
    const hit = await list.findByRole("button", { name: "Fix the bound" });
    expect(within(hit).getByTitle("From Build")).toBeTruthy();
    fireEvent.keyDown(field, { key: "Escape" });
    expect((field as HTMLInputElement).value).toBe("");
    fireEvent.click(list.getByRole("button", { name: "Show 1 more from Build" }));
    const built = await list.findByRole("button", { name: "Fix the bound" });
    expect(within(built).getByTitle("From Build")).toBeTruthy();
    fireEvent.click(list.getByRole("button", { name: "Only chats from Browse" }));
    expect(list.queryByRole("button", { name: "Fix the bound" })).toBeNull();
    expect(session.layout).toBe("browse");
  });

  it("puts each conversation under its day", () => {
    const now = new Date(2027, 0, 20, 0, 30).getTime();
    const at = (day: number, hour = 12) => dayOf(new Date(2027, 0, day, hour).getTime(), now);
    expect([at(20, 0), at(19, 23), at(18), at(13), at(12), at(-20)]).toEqual([
      ...["Today", "Yesterday", "Last 7 days", "Last 7 days", "Last 30 days", "Older"],
    ]);
  });

  it("opens one, and closes with Escape", async () => {
    await open();
    const id = talk("Why tides differ", "browse");
    const other = talk("Another page", "browse");
    await beside(id);
    fireEvent.click(button("Why tides differ"));
    fireEvent.keyDown(await screen.findByRole("textbox", { name: "Search all chats" }), {
      key: "Escape",
    });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Chat history" })).toBeNull());
    expect(document.activeElement).toBe(button("Why tides differ"));
    fireEvent.click(button("Why tides differ"));
    fireEvent.click(await screen.findByRole("button", { name: "Another page" }));
    await waitFor(() => expect(threadId()).toBe(other));
    expect(screen.queryByRole("dialog", { name: "Chat history" })).toBeNull();
  });
});
