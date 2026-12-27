// @vitest-environment jsdom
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
import type { AgentRun } from "../../lib/contracts";
import { page, run } from "../conversation/fixtures";
import { core, fillWindow, harbour, layOut, NOTICE, SILL, TIDES } from "./fake-core";

vi.mock("../../lib/ipc", async (original) =>
  (await import("./fake-core")).fakeIpc(original as never),
);

const { default: App } = await import("../../App");
// The window loads these after the first screen. Here they are ready from the start.
await Promise.all([
  import("../conversation/Conversation"),
  import("../notebook/Notebook"),
  import("../notebook/editor/PageEditor"),
]);
const { closeWorkspace, openWorkspace, session, setSession, tabs } = await import(
  "../../lib/app-state"
);
const { openThread } = await import("../conversation");
const { focusedTabId, setFocusedSide } = await import("./view");

// The whole window is drawn here, which takes a while on a busy computer.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

const cite = (n: number) => screen.getAllByRole("link", { name: new RegExp(`^${n}\\b|: `) });
const marker = (reply: string) =>
  within(screen.getByText(new RegExp(reply)).closest(".cv-reply") as HTMLElement)
    .getAllByRole("link")
    .at(0) as HTMLElement;
const found = () => core.named("browser_reveal");

/** A finished question about a page, with an answer that cites it. */
function answered(id: string, label: string, url: string, says: string): AgentRun {
  const source = page(label, core.pages[url]?.text ?? [], url);
  return run(id, {
    threadId: "talk",
    workspaceId: "harbour",
    context: [{ ...source, tabId: core.tabs.find((t) => t.url === url)?.id ?? "" }],
    transcript: [{ kind: "text", text: `${says} [${label}.p1].` }],
  });
}

async function open(width = 1440, layout: "browse" | "build" = "browse") {
  const talk = core.thread("harbour", "Tides and sills");
  talk.thread.id = "talk";
  talk.runs = [
    answered("r1", "S1", TIDES, "Waves add up"),
    answered("r2", "S2", SILL, "It dries"),
    answered("r3", "S3", NOTICE, "The lock closes"),
  ];
  fillWindow(width);
  render(() => <App panes={{}} />);
  await waitFor(() => expect(core.named("settings_load")).toHaveLength(1));
  await openWorkspace(harbour);
  for (const tab of core.tabs.filter((t) => t.workspaceId === "harbour")) core.load(tab.id);
  setSession("layout", layout);
  await openThread("talk");
  if (layout === "browse") {
    fireEvent.keyDown(document.body, { key: "j", code: "KeyJ", ctrlKey: true });
  }
  await screen.findByText(/Waves add up/);
}

beforeEach(() => {
  core.reset();
  layOut(() => {
    const { rightPanel, right } = session.panels.browse;
    return rightPanel ? right : 0;
  });
});
afterEach(async () => {
  cleanup();
  await closeWorkspace();
});

describe("a citation in a reply", () => {
  it("brings the tab it came from forward and leaves the conversation open", async () => {
    await open();
    fireEvent.click(marker("It dries"));
    await waitFor(() => expect(session.activeTabId).toBe("sill"));
    const passage = { url: SILL, text: "The sill dries at low water." };
    // The page was behind another one, so it is asked again once it is on screen.
    await waitFor(() => expect(found().length).toBeGreaterThan(1));
    expect(found().at(-1)).toEqual({ workspaceId: "harbour", tabId: "sill", ...passage });
    expect(core.shown.has("sill")).toBe(true);
    expect(screen.getByText(/Waves add up/)).toBeTruthy();
    expect(core.named("browser_navigate")).toEqual([]);
    expect(core.named("browser_reload")).toEqual([]);
  });

  it("opens a closed page again and finds the passage there", async () => {
    await open();
    core.tabs = core.tabs.filter((t) => t.id !== "sill");
    core.live.delete("sill");
    const { closeTab } = await import("../browser");
    await closeTab("sill");
    fireEvent.click(marker("It dries"));
    await waitFor(() => expect(tabs.some((t) => t.id.startsWith("made-"))).toBe(true));
    const made = tabs.find((t) => t.id.startsWith("made-"));
    expect(made?.url).toBe(SILL);
    core.load(made?.id as string);
    await waitFor(() => expect(found().length).toBeGreaterThan(1), { timeout: 3_000 });
    expect(session.activeTabId).toBe(made?.id);
    expect(core.named("tab_create")).toHaveLength(1);
    expect(screen.queryByText(/changed since it was read/)).toBeNull();
  });

  it("says a page has changed, and shows the passage as it was", async () => {
    await open();
    core.pages[SILL] = { title: "The harbour sill", text: ["Now something else."] };
    fireEvent.click(marker("It dries"));
    const said = await screen.findByText(/This page has changed since it was read/, undefined, {
      timeout: 7_000,
    });
    expect(said.closest("li")?.textContent).toContain("The sill dries at low water.");
  });

  it("uses the half of a split view that shows the page", async () => {
    await open();
    setSession("splitTabId", "sill");
    setFocusedSide("main");
    fireEvent.click(marker("It dries"));
    await waitFor(() => expect(focusedTabId()).toBe("sill"));
    expect([session.activeTabId, session.splitTabId]).toEqual(["tides", "sill"]);
    fireEvent.click(marker("Waves add up"));
    await waitFor(() => expect(focusedTabId()).toBe("tides"));
    expect([session.activeTabId, session.splitTabId]).toEqual(["tides", "sill"]);
  });

  it("opens the Browser tool in Build, next to the conversation", async () => {
    await open(1440, "build");
    expect(session.buildTool).toBeNull();
    fireEvent.click(marker("The lock closes"));
    await waitFor(() => expect(session.activeTabId).toBe("notice"));
    expect(session.layout).toBe("build");
    expect(session.buildTool).toBe("browser");
    expect(screen.getByText(/The lock closes/).closest("[hidden]")).toBeNull();
  });

  it("leads back to the saved passage when a small window shows only the page", async () => {
    await open(640);
    core.pages[SILL] = { title: "The harbour sill", text: ["Now something else."] };
    fireEvent.click(marker("It dries"));
    const back = await screen.findByRole(
      "button",
      { name: "Show saved passage" },
      { timeout: 7_000 },
    );
    fireEvent.click(back);
    await waitFor(() =>
      expect(screen.getByText("The sill dries at low water.").closest("[hidden]")).toBeNull(),
    );
  });

  it("does not link an id that was never sent", async () => {
    await open();
    const talk = core.entry("talk");
    talk.runs.push(
      run("r4", {
        threadId: "talk",
        workspaceId: "harbour",
        transcript: [{ kind: "text", text: "Made up [S9.p9]." }],
      }),
    );
    core.emit("thread:changed", { workspaceId: "harbour", threadId: "talk" });
    const reply = (await screen.findByText(/Made up/)).closest(".cv-reply") as HTMLElement;
    expect(within(reply).queryAllByRole("link")).toEqual([]);
    expect(reply.textContent).toMatch(/source missing/);
    expect(cite(1).length).toBeGreaterThan(0);
  });
});

describe("a citation on a notebook page", () => {
  const keep = (url: string, excerpt: string) => {
    const when = { createdAt: 1, updatedAt: 1 };
    const book = { id: "book", workspaceId: "harbour", title: "Tides", pages: 1, ...when };
    core.books = [
      {
        ...book,
        color: "blue",
        symbol: "wave",
        favorite: false,
        texture: "cloth",
        picture: null,
        fields: [],
        arrangement: {},
        daily: false,
      },
    ];
    const source = { id: "abc123", url, title: "The harbour sill", capturedAt: 1, excerpt };
    const note = { id: "note", workspaceId: "harbour", notebookId: "book", title: "Sills" };
    core.notes = [{ ...note, ...when, body: "It dries.[^abc123]", sources: [source], position: 0 }];
  };
  const marked = "Source 1: The harbour sill";
  const openNotebook = async () => {
    await open();
    setSession({ openNotebookId: "book", openNoteId: "note" });
    setSession("panels", "browse", "rightPanel", "notebook");
    return screen.findByRole("button", { name: marked });
  };

  it("finds the open tab with that page and shows the passage, beside the notebook", async () => {
    keep(SILL, "The sill dries at low water.");
    fireEvent.click(await openNotebook());
    await waitFor(() => expect(session.activeTabId).toBe("sill"));
    await waitFor(() => expect(core.shown.has("sill")).toBe(true));
    expect(core.named("tab_create")).toEqual([]);
    expect(screen.getByRole("button", { name: marked })).toBeTruthy();
  });

  it("says when the page has changed and shows what was kept", async () => {
    keep(SILL, "The sill dried last summer.");
    fireEvent.click(await openNotebook());
    await screen.findByText(/This page has changed since you captured it/);
    expect(screen.getByText("The sill dried last summer.")).toBeTruthy();
  });
});

describe("where the person was on the page", () => {
  const about = (id: string) =>
    core.calls.filter((c) => c.command.startsWith("browser_") && c.args?.id === id);
  const size = (id: string) => about(id).findLast((c) => c.args.bounds)?.args.bounds;

  it("stays: opening, resizing and closing the conversation only gives the page a new size", async () => {
    await open();
    await waitFor(() => expect(core.named("browser_show")).toMatchObject([{ id: "tides" }]));
    await waitFor(() => expect(size("tides")).toMatchObject({ width: 800 }));
    // It is up once it has been seen to draw.
    await waitFor(() => expect(core.named("browser_snapshot")).toHaveLength(1));
    core.calls = [];
    setSession("panels", "browse", "right", 560);
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => expect(size("tides")).toMatchObject({ width: 660 }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Ask a question" }), { key: "Escape" });
    await waitFor(() => expect(size("tides")).toMatchObject({ width: 1220 }));
    fireEvent.keyDown(document.body, { key: "j", code: "KeyJ", ctrlKey: true });
    await waitFor(() => expect(size("tides")).toMatchObject({ width: 660 }));
    const done = new Set(about("tides").map((c) => c.command));
    expect([...done].sort()).toEqual(["browser_focus", "browser_set_bounds"]);
  });
});
