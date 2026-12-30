// @vitest-environment jsdom
/** Sticky notes in the whole window: written over a page, and found again in Research. */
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
import type { Sticky } from "../../lib/commands/sticky";
import { core, fillWindow, harbour, layOut } from "../shell/fake-core";

const store = vi.hoisted(() => ({
  handlers: {} as Record<string, (args: never) => unknown>,
  /** Held back, as by a slow disk. */
  wait: null as Promise<void> | null,
}));
vi.mock("../../lib/ipc", async (original) => {
  const base = await (await import("../shell/fake-core")).fakeIpc(original as never);
  return {
    ...base,
    call: async (command: string, args: never) => {
      const own = store.handlers[command];
      if (!own || core.refuse[command]) return base.call(command, args);
      core.calls.push({ command, args });
      if (command === "sticky_create") await store.wait;
      return structuredClone(own(structuredClone(args)) ?? null);
    },
  };
});

const { default: App } = await import("../../App");
const { notebookHandlers } = await import("../../dev/mock-notebook");
await Promise.all([
  import("../conversation/Conversation"),
  import("../notebook/Notebook"),
  import("../research/Research"),
  import("../research/Side"),
]);
const { closeWorkspace, openWorkspace, session, setSession } = await import("../../lib/app-state");
const { dismissToast } = await import("../../ui");
const { flushAll } = await import("../../lib/flush");
const sticky = await import(".");
const { refreshStickies } = await import("./state");

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

const kept = () => store.handlers.sticky_list?.(undefined as never) as Sticky[];
const texts = () =>
  kept().map((n) => (n.title && n.body ? `${n.title}\n${n.body}` : n.title || n.body));
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const press = async (name: string | RegExp) => fireEvent.click(await button(name));
const note = () => screen.findByRole("region", { name: "Sticky note" });
const paper = async () => within(await note()).getByRole<HTMLTextAreaElement>("textbox");
const write = async (value: string) => fireEvent.input(await paper(), { target: { value } });
const gone = () => waitFor(() => expect(document.querySelector(".sn-note")).toBeNull());
const shortcut = () =>
  fireEvent.keyDown(document.activeElement ?? document.body, {
    ...{ key: "J", code: "KeyJ", ctrlKey: true, shiftKey: true },
  });

async function open() {
  store.handlers = notebookHandlers(["elsewhere"]) as typeof store.handlers;
  await refreshStickies();
  render(() => <App panes={{}} />);
  await waitFor(() => expect(core.named("settings_load").length).toBeGreaterThan(0));
  await openWorkspace(harbour);
  // A key does something once the window has drawn.
  await screen.findByRole("button", { name: "Sticky note" });
  for (const tab of core.tabs.filter((t) => t.workspaceId === harbour.id)) core.load(tab.id);
}
const wall = async () => {
  setSession("layout", "research");
  await press("Notes");
  return within(await screen.findByRole("region", { name: "Notes" }));
};

beforeEach(() => {
  core.reset();
  localStorage.clear();
  fillWindow(1536);
  layOut(() => 0);
});
afterEach(async () => {
  store.wait = null;
  await flushAll();
  sticky.putAway();
  await waitFor(() => expect(sticky.sheet()).toBeNull());
  cleanup();
  dismissToast();
  await closeWorkspace();
});

describe("a note over the page", () => {
  it("has the caret at once and keeps every word without being asked", async () => {
    await open();
    await press("Sticky note");
    const area = await paper();
    await waitFor(() => expect(document.activeElement).toBe(area));
    expect(kept()).toEqual([]);
    fireEvent.input(area, { target: { value: "F" } });
    await waitFor(() => expect(texts()).toEqual(["F"]));
    fireEvent.input(area, { target: { value: "Ferry\nThe 7:40" } });
    await waitFor(() => expect(texts()).toEqual(["Ferry\nThe 7:40"]));
    expect(kept()).toHaveLength(1);
    expect(document.activeElement).toBe(area);
  });

  it("knows the page it was written on", async () => {
    await open();
    const tab = session.activeTabId;
    const { runtime } = await import("../../lib/app-state");
    const page = tab ? runtime[tab] : undefined;
    expect(page?.url).toMatch(/^https?:/);
    await press("Sticky note");
    await write("Ask about this");
    await waitFor(() => expect(kept()[0]?.sources[0]?.url).toBe(page?.url));
  });

  it("belongs to the project in Build, whatever page is open", async () => {
    await open();
    setSession("layout", "build");
    await press("Sticky note");
    await write("Rename the takes");
    await waitFor(() => expect(kept()).toHaveLength(1));
    expect(kept()[0]).toMatchObject({ workspaceId: harbour.id, sources: [] });
    expect(within(await note()).getByText(harbour.name)).toBeTruthy();
  });

  it("goes with Escape and comes back as it was, also when it was quicker than the disk", async () => {
    await open();
    let go = () => {};
    store.wait = new Promise((done) => {
      go = done;
    });
    shortcut();
    await write("Quick");
    await write("Quick thought");
    fireEvent.keyDown(await paper(), { key: "Escape" });
    await gone();
    shortcut();
    expect((await paper()).value).toBe("Quick thought");
    fireEvent.keyDown(await paper(), { key: "Escape" });
    await gone();
    go();
    await waitFor(() => expect(texts()).toEqual(["Quick thought"]));
    shortcut();
    expect((await paper()).value).toBe("Quick thought");
    expect(kept()).toHaveLength(1);
  });

  it("leaves what is being written alone when its first words are kept", async () => {
    await open();
    let go = () => {};
    store.wait = new Promise((done) => {
      go = done;
    });
    shortcut();
    await write("Ferry");
    await write("Ferry at 7:40\n");
    const area = await paper();
    area.setSelectionRange(5, 5);
    go();
    await waitFor(() => expect(texts()).toEqual(["Ferry at 7:40"]));
    expect(area.value).toBe("Ferry at 7:40\n");
    expect(area.selectionStart).toBe(5);
  });

  it("keeps the words when the first try to save them fails", async () => {
    await open();
    core.refuse.sticky_create = "The disk is full.";
    shortcut();
    await write("Not lost");
    expect(await screen.findByText(/not saved yet/)).toBeTruthy();
    expect(sticky.unkeptNotes()).toBe(1);
    delete core.refuse.sticky_create;
    await flushAll();
    expect(texts()).toEqual(["Not lost"]);
    expect(sticky.unkeptNotes()).toBe(0);
  });

  it("starts a new one and goes through the earlier ones, and leaves no empty ones", async () => {
    await open();
    shortcut();
    await write("First");
    await waitFor(() => expect(kept()).toHaveLength(1));
    const press = async (name: string) =>
      fireEvent.click(within(await note()).getByRole("button", { name }));
    await press("New note");
    expect((await paper()).value).toBe("");
    await write("Second");
    await waitFor(() => expect(kept()).toHaveLength(2));
    await press("Older note");
    await waitFor(async () => expect((await paper()).value).toBe("First"));
    await press("Newer note");
    await waitFor(async () => expect((await paper()).value).toBe("Second"));
    await write("");
    await press("Put away");
    await gone();
    await waitFor(() => expect(texts()).toEqual(["First"]));
  });

  it("cuts an opening of its own and never hides the page", async () => {
    await open();
    const hidden = () => core.named("browser_hide").length;
    const before = hidden();
    shortcut();
    await note();
    const holes = () =>
      core.named("frame_hole") as unknown as { hole: { width: number } | null; of?: string }[];
    await waitFor(() => expect(holes().at(-1)?.hole?.width).toBe(300));
    expect(holes().every((h) => h.of === "note")).toBe(true);
    expect(hidden()).toBe(before);
    fireEvent.keyDown(await paper(), { key: "Escape" });
    await waitFor(() => expect(holes().at(-1)).toEqual({ hole: null, of: "note" }));
  });

  it("is moved and stretched by keys alone", async () => {
    await open();
    shortcut();
    const own = await note();
    const at = () => [Number.parseInt(own.style.left, 10), Number.parseInt(own.style.width, 10)];
    await waitFor(() => expect(at()[1]).toBe(300));
    const [x] = at();
    fireEvent.keyDown(within(own).getByRole("button", { name: /^Move the note/ }), {
      key: "ArrowLeft",
    });
    await waitFor(() => expect(at()[0]).toBe((x ?? 0) - 16));
    fireEvent.keyDown(within(own).getByRole("button", { name: /^Resize the note/ }), {
      key: "ArrowRight",
    });
    await waitFor(() => expect(at()[1]).toBe(316));
  });
});

describe("the wall", () => {
  it("has the notes of every project, found by their words or where they are from", async () => {
    await open();
    for (const [workspaceId, title] of [
      [harbour.id, "Ferry"],
      ["elsewhere", "Gauge"],
    ])
      store.handlers.sticky_create?.({
        ...{ workspaceId, title, body: "x", tint: "sage" },
        sources: [
          {
            id: title,
            title: `${title} page`,
            url: `https://${title}.example/`,
            capturedAt: 1,
            excerpt: null,
          },
        ],
      } as never);
    await refreshStickies();
    const own = await wall();
    const names = () =>
      own.getAllByRole("listitem").map((li) => li.querySelector("strong")?.textContent);
    await waitFor(() => expect(names().sort()).toEqual(["Ferry", "Gauge"]));
    const search = own.getByRole("textbox", { name: "Search notes" });
    fireEvent.input(search, { target: { value: "gauge.example" } });
    expect(names()).toEqual(["Gauge"]);
    fireEvent.input(search, { target: { value: "nothing like it" } });
    expect(own.getByText("No note has these words.")).toBeTruthy();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(names()).toHaveLength(2);
    // The quiet notebook they are kept in is not one of the books.
    fireEvent.click(own.getByRole("button", { name: "Notebooks" }));
    expect(kept()).toHaveLength(2);
    expect(core.named("notebook_list").length).toBeGreaterThan(0);
    await screen.findByRole("button", { name: /^Notes\s*2 notes$/ });
  });

  it("pins, opens, deletes with a way back, and makes a page of a note", async () => {
    await open();
    const add = (title: string) =>
      store.handlers.sticky_create?.({
        ...{ workspaceId: harbour.id, title, body: "", tint: "straw", sources: [] },
      } as never);
    add("Older");
    add("Newer");
    await refreshStickies();
    const own = await wall();
    const cards = () =>
      own.getAllByRole("listitem").map((li) => li.querySelector("strong")?.textContent);
    const card = (name: string) =>
      own.getAllByRole("listitem").find((li) => li.textContent?.includes(name)) as HTMLElement;
    await waitFor(() => expect(cards()).toHaveLength(2));
    const last = cards()[1] ?? "";
    fireEvent.click(within(card(last)).getByRole("button", { name: "Pin to the top" }));
    await waitFor(() => expect(cards()[0]).toBe(last));
    expect(kept().find((n) => n.title === last)?.pinned).toBe(true);

    fireEvent.click(within(card("Older")).getByRole("button", { name: /^Older/ }));
    expect((await paper()).value).toBe("Older");
    fireEvent.keyDown(await paper(), { key: "Escape" });
    await gone();

    fireEvent.keyDown(within(card("Older")).getByRole("button", { name: /^Older/ }), {
      key: "Delete",
    });
    await waitFor(() => expect(cards()).toEqual(["Newer"]));
    await press("Undo");
    await waitFor(() => expect(cards()).toHaveLength(2));

    fireEvent.contextMenu(card("Newer"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Make it a notebook page" }));
    await waitFor(() => expect(texts()).toEqual(["Older"]));
    const books = store.handlers.notebook_list?.({ workspaceId: harbour.id } as never) as object[];
    expect(books).toHaveLength(1);
  });

  it("goes into a message only when it is put there", async () => {
    await open();
    shortcut();
    await write("Only for me");
    await waitFor(() => expect(kept()).toHaveLength(1));
    const goes = { name: "Goes with this message" };
    const along = () => screen.queryByRole("list", goes)?.textContent ?? "";
    expect(along()).not.toContain("Only for me");
    const own = await wall();
    fireEvent.contextMenu(await own.findByRole("listitem"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Add to message" }));
    await waitFor(() => expect(along()).toContain("Only for me"));
  });
});

it("puts selected words of a page under the note that is out, with their page", async () => {
  await open();
  const tab = session.activeTabId ?? "";
  sticky.addPassage("Two dozen waves are enough.", tab);
  const area = await paper();
  expect(area.value).toContain("> Two dozen waves are enough.");
  await waitFor(() => expect(kept()[0]?.sources).toHaveLength(1));
  expect(kept()[0]?.sources[0]?.excerpt).toBe("Two dozen waves are enough.");
  sticky.addPassage("Most ports.", tab);
  await waitFor(() => expect((area.value.match(/^>/gm) ?? []).length).toBe(2));
  await waitFor(() => expect(texts()[0]).toBe(area.value));
  // The same page is named once.
  expect(kept()[0]?.sources).toHaveLength(1);
});

it("is shown where it belongs when a link or a search leads to it", async () => {
  await open();
  const made = store.handlers.sticky_create?.({
    ...{ workspaceId: harbour.id, title: "Found", body: "", tint: "straw", sources: [] },
  } as never) as Sticky;
  await refreshStickies();
  setSession("layout", "research");
  const { showNotebook } = await import("../shell/view");
  showNotebook({ notebookId: made.notebookId, noteId: made.id });
  expect((await paper()).value).toBe("Found");
  await screen.findByRole("region", { name: "Notes" });
});

it("is the same note on the new tab page, which takes in what was there before", async () => {
  await open();
  const { Notes } = await import("../newtab/widgets/Notes");
  const { container } = render(() => <Notes />);
  const field = () => container.querySelector("textarea") as HTMLTextAreaElement;
  const own = within(container);
  fireEvent.input(field(), { target: { value: "From the new tab" } });
  await waitFor(() => expect(texts()).toEqual(["From the new tab"]));
  fireEvent.blur(field());
  shortcut();
  await waitFor(async () => expect((await paper()).value).toBe("From the new tab"));
  await write("Changed over the page");
  expect(field().value).toBe("Changed over the page");
  fireEvent.click(own.getByRole("button", { name: "New note" }));
  expect(field().value).toBe("");
  expect((await paper()).value).toBe("Changed over the page");
});

it("names no page in a window that keeps nothing", async () => {
  await open();
  const { pageSource } = await import("./origin");
  const tab = session.activeTabId ?? "";
  expect(pageSource(tab)).not.toBeNull();
  Object.assign(window, { __NAGI_INCOGNITO__: true });
  try {
    expect(pageSource(tab)).toBeNull();
  } finally {
    Reflect.deleteProperty(window, "__NAGI_INCOGNITO__");
  }
});
