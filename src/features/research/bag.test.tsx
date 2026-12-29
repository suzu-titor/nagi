// @vitest-environment jsdom
/** The Bag, unified Research hierarchy, drag/menu attach, and truthful progress states. */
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
import type { Space } from "../../lib/commands/spaces";
import { core, fillWindow, harbour, layOut } from "../shell/fake-core";

const store = vi.hoisted(() => ({ handlers: {} as Record<string, (args: never) => unknown> }));
vi.mock("../../lib/ipc", async (original) => {
  const base = await (await import("../shell/fake-core")).fakeIpc(original as never);
  return {
    ...base,
    call: async (command: string, args: never) => {
      const own = store.handlers[command];
      if (!own || core.refuse[command]) return base.call(command, args);
      core.calls.push({ command, args });
      try {
        return structuredClone(own(structuredClone(args)));
      } catch (e) {
        const { code, message } = e as { code: string; message: string };
        throw new base.AppError(code, message);
      }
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
  import("./Dialogs"),
  import("./Research"),
  import("./Side"),
]);
const { closeWorkspace, openWorkspace, session, setSession } = await import("../../lib/app-state");
const { draft } = await import("../conversation/state");
const { setHandoffs } = await import("../handoff/state");
const { clearAll } = await import("./state");
const { setBagChosen } = await import("./place");
const { clearQuestion, flushQuestion } = await import("./question");
const { dismissToast } = await import("../../ui");

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

const lantern = {
  id: "lights",
  name: "Lantern",
  path: null,
  trusted: false,
  createdAt: 2,
  lastOpenedAt: 2,
};

async function openProject(mode: "empty" | "one" | "many") {
  const projects = mode === "empty" ? ["elsewhere", "nowhere"] : [harbour.id, lantern.id];
  const books: Handlers = notebookHandlers(projects);
  const res: Handlers = researchHandlers(projects, books);
  if (mode === "one") {
    const all = books.notebook_list?.({ workspaceId: harbour.id }) ?? [];
    for (const extra of all.slice(1))
      books.notebook_delete?.({ workspaceId: harbour.id, id: extra.id });
  }
  const spaces: Space[] = [
    {
      id: "study",
      name: "Study",
      icon: "book",
      tint: "lamp",
      homeId: null,
      lastId: null,
      archivedAt: null,
      removedAt: null,
      projects: [{ id: harbour.id, icon: "folder", tint: "slate", folded: true, archivedAt: null }],
    },
    {
      id: "work",
      name: "Work",
      icon: "briefcase",
      tint: "dusk",
      homeId: null,
      lastId: null,
      archivedAt: null,
      removedAt: null,
      projects: [{ id: lantern.id, icon: "folder", tint: "slate", folded: true, archivedAt: null }],
    },
  ];
  store.handlers = {
    ...books,
    ...res,
    workspace_list: () => [harbour, lantern],
    space_list: () => spaces,
  } as typeof store.handlers;
  render(() => <App panes={{}} />);
  await waitFor(() => expect(core.named("settings_load").length).toBeGreaterThan(0));
  await openWorkspace(harbour);
  for (const tab of core.tabs.filter((t) => t.workspaceId === harbour.id)) core.load(tab.id);
  setSession("layout", "research");
}

const press = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole("button", { name }));
const pick = async (name: string) => fireEvent.click(await screen.findByRole("menuitem", { name }));
const type = (field: HTMLElement, value: string) => fireEvent.input(field, { target: { value } });

beforeEach(() => {
  core.reset();
  localStorage.clear();
  setBagChosen(null);
  setHandoffs([]);
  fillWindow(1536);
  layOut(() => 0);
});

afterEach(async () => {
  setBagChosen(null);
  setHandoffs([]);
  clearQuestion();
  await flushQuestion();
  dismissToast();
  cleanup();
  await closeWorkspace();
  clearAll();
});

describe("the Bag", () => {
  it("invites to the first notebook when empty, with Obsidian/Notion import", async () => {
    await openProject("empty");
    await screen.findByRole("heading", { name: "Start your first notebook", level: 1 });
    await screen.findByRole("button", { name: "Import from Obsidian or Notion" });
    await screen.findByRole("textbox", { name: "Your question" });
  });

  it("opens straight into a single notebook and lets you step back to the bag", async () => {
    await openProject("one");
    await waitFor(() => expect(session.notebookFull).toBe(true));
    await screen.findByDisplayValue("How a prediction is made");
    const side = document.querySelector(".rs-side") as HTMLElement;
    fireEvent.click(await within(side).findByRole("button", { name: "Bag" }));
    await screen.findByRole("heading", { name: "Bag", level: 1 });
    expect(session.notebookFull).toBe(false);
  });

  it("pins, reorders, archives with undo, and searches across names, pages and sources", async () => {
    await openProject("many");
    await screen.findByRole("heading", { name: "Bag", level: 1 });
    const well = within(await screen.findByRole("region", { name: "Notebooks in this bag" }));
    const fieldTrips = await well.findByRole("button", { name: /^Field trips/ });
    fieldTrips.focus();

    // Pin by keyboard.
    fireEvent.keyDown(fieldTrips, { key: "p" });
    const pinnedRegion = await screen.findByRole("region", { name: "Pinned notebooks" });
    await within(pinnedRegion).findByRole("button", { name: /^Field trips/ });

    // Reorder inside pinned pocket by keyboard.
    const pinnedBtn = await within(pinnedRegion).findByRole("button", { name: /^Field trips/ });
    pinnedBtn.focus();
    fireEvent.keyDown(pinnedBtn, { key: "ArrowUp", altKey: true });
    await waitFor(() => expect(core.named("notebook_reorder").length).toBeGreaterThan(0));

    // Archive and undo.
    fireEvent.click(await screen.findByRole("button", { name: "More for Chart typography" }));
    await pick("Archive");
    await screen.findByRole("button", { name: /^Archive \(1\)/ });
    await press("Undo");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Archive \(1\)/ })).toBeNull(),
    );

    // Search matches page contents and sources across the bag.
    const search = await screen.findByRole("textbox", {
      name: "Search notebooks, pages and sources",
    });
    type(search, "estuary");
    await screen.findByRole("heading", { name: "Pages", level: 2 });
    await screen.findByText("What to bring");
    type(search, "colour");
    await screen.findByRole("heading", { name: "Research and sources", level: 2 });
    expect((await screen.findAllByText("Colour at night")).length).toBeGreaterThanOrEqual(1);
  });

  it("moves or copies a notebook to another project across modes", async () => {
    await openProject("many");
    await screen.findByRole("heading", { name: "Bag", level: 1 });
    fireEvent.click(await screen.findByRole("button", { name: "More for Field trips" }));
    await pick("Copy to another project…");
    const dialog = within(await screen.findByRole("dialog"));
    await dialog.findByText("Work");
    fireEvent.click(await dialog.findByRole("button", { name: /^Lantern/ }));
    await waitFor(() => expect(core.named("notebook_transfer")).toHaveLength(1));
    expect(core.named("notebook_transfer")[0]).toMatchObject({
      toWorkspaceId: lantern.id,
      mode: "copy",
    });
  });

  it("attaches a notebook to the conversation by menu/key and shows what goes along", async () => {
    await openProject("many");
    const well = within(await screen.findByRole("region", { name: "Notebooks in this bag" }));
    const book = await well.findByRole("button", { name: /^Learning tides/ });
    book.focus();
    fireEvent.keyDown(book, { key: "a" });
    await waitFor(() =>
      expect(draft().attachments.some((a) => a.title === "Notebook: Learning tides")).toBe(true),
    );
    expect(core.named("ask_start")).toHaveLength(0);
    await screen.findByText("Notebook: Learning tides");
  });

  it("shows truthful progress without 'Start reading' or 'not read yet' while Nagi searches", async () => {
    await openProject("many");
    // Open Learning tides -> Why tides differ.
    const well = within(await screen.findByRole("region", { name: "Notebooks in this bag" }));
    fireEvent.click(await well.findByRole("button", { name: /^Learning tides/ }));
    const side = document.querySelector(".rs-side") as HTMLElement;
    fireEvent.click(await within(side).findByRole("button", { name: "Why tides differ" }));
    await screen.findByRole("heading", { name: "Why tides differ", level: 1 });

    // Simulate active web search/reading handoff on this research.
    setHandoffs([
      {
        id: "h1",
        kind: "research",
        fromThreadId: null,
        workspaceId: harbour.id,
        threadId: "t1",
        researchId: session.research.id,
        text: "Why tides differ",
        state: "working",
        createdAt: Date.now(),
        detail: {
          title: "Why tides differ",
          step: "read",
          runId: null,
          who: { provider: "claude", model: null, effort: null },
          searches: [{ words: "harbour tides", found: 5 }],
          engine: "DuckDuckGo",
          pages: [
            {
              url: "https://ocean.example.org/a",
              title: "Harbour waves",
              state: "kept",
              why: null,
              sourceId: null,
            },
            {
              url: "https://ocean.example.org/b",
              title: "Locked chart",
              state: "failed",
              why: "asks whether you are a person",
              sourceId: null,
            },
          ],
          needs: null,
          noteId: null,
          problem: null,
        },
      },
    ]);

    await screen.findByText(/Reading pages, 1 page kept, 1 failed/);
    expect(screen.queryByRole("button", { name: "Start reading" })).toBeNull();
    expect(screen.queryByText(/not read yet/i)).toBeNull();
  });

  it("shows every saved source of the project from the Bag Sources view", async () => {
    await openProject("many");
    const switcher = await screen.findByRole("radiogroup", { name: "Show the bag as" });
    fireEvent.click(within(switcher).getByRole("radio", { name: "Sources" }));
    const region = within(await screen.findByRole("region", { name: "Sources in this bag" }));
    await region.findByRole("button", { name: /^How tide predictions work/ });
    await region.findByRole("button", { name: /^rounding\.md/ });
  });
});
