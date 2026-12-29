// @vitest-environment jsdom
/** Research in the whole window, with an in-memory core. */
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
import { looking, setLooking } from "../handoff/looking";
import { core, fillWindow, harbour, layOut, SILL, TIDES } from "../shell/fake-core";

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
const { closeWorkspace, openWorkspace, saveSession, session, setSession } = await import(
  "../../lib/app-state"
);
const { draft } = await import("../conversation/state");
const { clearAll } = await import("./state");
const { dismissToast } = await import("../../ui");

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

const ask = <T,>(command: string, args: object) => store.handlers[command]?.(args as never) as T;
const inHarbour = { workspaceId: harbour.id };
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const press = async (name: string | RegExp) => fireEvent.click(await button(name));
const pick = async (name: string, role = "menuitem") =>
  fireEvent.click(await screen.findByRole(role, { name }));
const type = (field: HTMLElement, value: string) => fireEvent.input(field, { target: { value } });
const list = () => screen.findByRole("list", { name: "Sources" });
const row = async (title: string) =>
  within(await list()).findByRole("button", { name: new RegExp(`^${title}`) });
const names = async () =>
  [...(await list()).querySelectorAll(".rs-row-title")].map((n) =>
    n.textContent?.replace(", unread", ""),
  );
const said = (words: string | RegExp) => screen.findByText(words, { selector: ".ui-toast *" });
const tick = async (title: string) =>
  fireEvent.click(await screen.findByRole("checkbox", { name: `Choose ${title}` }));
/** From the menu behind the plus, which is also on the start of the research. */
const add = async (from: string) => {
  fireEvent.click(screen.getAllByRole("button", { name: "Add a source" })[0] as HTMLElement);
  await pick(from);
};
const text = () => screen.findByRole("article", { name: /^Text of/ });
const highlightsOf = (researchId: string) =>
  ask<{ text: string; note: string; color: string }[]>("research_highlight_list", {
    ...{ ...inHarbour, researchId },
  });

/** `sample` has the made-up research of the mock in it. Without, the project is empty. */
async function open(sample: boolean) {
  const projects = sample ? [harbour.id, "lights"] : ["elsewhere", "nowhere"];
  const books: Handlers = notebookHandlers(projects);
  store.handlers = { ...books, ...researchHandlers(projects, books) } as typeof store.handlers;
  render(() => <App panes={{}} />);
  await waitFor(() => expect(core.named("settings_load").length).toBeGreaterThan(0));
  await openWorkspace(harbour);
  for (const tab of core.tabs.filter((t) => t.workspaceId === harbour.id)) core.load(tab.id);
  setSession("layout", "research");
}
const openSample = async () => {
  await open(true);
  const bag = within(await screen.findByRole("region", { name: "Notebooks in this bag" }));
  fireEvent.click(await bag.findByRole("button", { name: /^Learning tides/ }));
  const side = document.querySelector(".rs-side") as HTMLElement;
  fireEvent.click(await within(side).findByRole("button", { name: "Why tides differ" }));
  await screen.findByRole("heading", { name: "Why tides differ", level: 1 });
  await row("How tide predictions work");
};

beforeEach(() => {
  core.reset();
  localStorage.clear();
  fillWindow(1536);
  layOut(() => 0);
});
afterEach(async () => {
  dismissToast();
  cleanup();
  await closeWorkspace();
  // The next test starts the app anew, and must not find this one's list in it.
  clearAll();
});

describe("starting", () => {
  it("invites to a first research, which gets a notebook of its own", async () => {
    await open(false);
    await screen.findByRole("heading", { name: "What do you want to find out?" });
    await press("Start with");
    await pick("Without a question…");
    type(await screen.findByLabelText("Title"), "The harbour sill");
    type(screen.getByLabelText("Question"), "When does it dry?");
    fireEvent.submit(document.querySelector("dialog form") as HTMLFormElement);
    await screen.findByRole("heading", { name: "The harbour sill", level: 1 });
    expect(screen.getByText("When does it dry?")).toBeTruthy();
    expect(core.named("research_create")).toHaveLength(1);
    await waitFor(() => expect(session.openNotebookId).not.toBeNull());
    const [book] = ask<{ id: string; title: string }[]>("notebook_list", inHarbour);
    expect(book).toMatchObject({ id: session.openNotebookId, title: "The harbour sill" });
  });

  it("says a question once when the research is named after it", async () => {
    await open(false);
    await press("Start with");
    await pick("Without a question…");
    type(await screen.findByLabelText("Title"), "When does the sill dry?");
    type(screen.getByLabelText("Question"), "When does the sill dry?");
    fireEvent.submit(document.querySelector("dialog form") as HTMLFormElement);
    await screen.findByRole("heading", { name: "When does the sill dry?", level: 1 });
    expect(document.querySelector(".rs-question")).toBeNull();
    expect(screen.queryByRole("button", { name: "Write down the question" })).toBeNull();
  });

  it("shows notebooks in the bag and opens a notebook's research and sources", async () => {
    await open(true);
    const bag = within(await screen.findByRole("region", { name: "Notebooks in this bag" }));
    await bag.findByRole("button", { name: /^Learning tides/ });
    await bag.findByRole("button", { name: /^Harbour lights/ });
    await bag.findByRole("button", { name: /^Chart typography/ });
    fireEvent.click(await bag.findByRole("button", { name: /^Harbour lights/ }));
    const side = document.querySelector(".rs-side") as HTMLElement;
    fireEvent.click(await within(side).findByRole("button", { name: "Colour at night" }));
    await within(await text()).findByText(/Red keeps night vision/);
  });

  it("archives, finishes and deletes a research, and brings it back", async () => {
    await openSample();
    await press("More for this research");
    await pick("Mark as done");
    await screen.findByText(/^\s*Done\./);
    await press("More for this research");
    await pick("Delete");
    await waitFor(() => expect(ask<unknown[]>("research_list", inHarbour)).toHaveLength(2));
    fireEvent.click(await button("Undo"));
    await waitFor(() => expect(ask<unknown[]>("research_list", inHarbour)).toHaveLength(3));
  });
});

describe("collecting", () => {
  it("keeps the text of open tabs, in order, once each", async () => {
    await open(false);
    await press("Start with");
    await pick("Without a question…");
    type(await screen.findByLabelText("Title"), "The sill");
    fireEvent.submit(document.querySelector("dialog form") as HTMLFormElement);
    await press("Choose open tabs");
    fireEvent.click(await screen.findByRole("checkbox", { name: /^How tide predictions work/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /^The harbour sill/ }));
    await press("Add 2 pages");
    await said(/Added 2 sources to “The sill”/);
    expect(await names()).toEqual(["How tide predictions work", "The harbour sill"]);
    fireEvent.click(await row("The harbour sill"));
    await within(await text()).findByText("The sill dries at low water.");
    // The page goes away, the text does not.
    core.pages[SILL] = { title: "Moved", text: [] };
    fireEvent.click(await row("How tide predictions work"));
    fireEvent.click(await row("The harbour sill"));
    await within(await text()).findByText("The sill dries at low water.");
  });

  it("says when a page has no text, and keeps its address", async () => {
    await openSample();
    core.pages[SILL] = { title: "The harbour sill", text: [] };
    await add("Open tabs…");
    fireEvent.click(await screen.findByRole("checkbox", { name: /^The harbour sill/ }));
    await press("Add 1 page");
    await said(/“The harbour sill” has no text that Nagi can read, so only its address was kept/);
    await row("The harbour sill");
  });

  it("takes in a file and a notebook page", async () => {
    await openSample();
    await add("File from this project…");
    fireEvent.click(await button("docs"));
    fireEvent.click(await button("stations.md"));
    await said(/Added “stations.md”/);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await add("Notebook page…");
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: /^How a prediction is/ }));
    await said(/Added “How a prediction is made”/);
    expect((await names()).slice(-2)).toContain("Harmonic constituents");
    expect(await names()).toEqual(
      expect.arrayContaining(["stations.md", "How a prediction is made"]),
    );
  });
});

describe("the reading list", () => {
  it("searches in the texts and shows only what is unread or tagged", async () => {
    await openSample();
    type(screen.getByRole("textbox", { name: "Search in the sources" }), "offshore wind");
    await waitFor(async () => expect(await names()).toEqual(["How tide predictions work"]));
    screen.getByText(/a steady offshore wind/);
    type(screen.getByRole("textbox", { name: "Search in the sources" }), "");
    await waitFor(async () => expect(await names()).toHaveLength(4));
    await press("Show and arrange");
    await pick("Unread", "menuitemradio");
    await waitFor(async () =>
      expect(await names()).toEqual(["Station data format", "Harmonic constituents"]),
    );
    await press("Show all");
    await press("Show and arrange");
    await pick("waves", "menuitemradio");
    await waitFor(async () => expect(await names()).toEqual(["Harmonic constituents"]));
  });

  it("moves a source with the keyboard and into a folder", async () => {
    await openSample();
    const first = await row("How tide predictions work");
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown", altKey: true });
    await waitFor(async () => expect((await names())[0]).toBe("Station data format"));
    await screen.findByText("How tide predictions work moved down");
    fireEvent.contextMenu(await row("How tide predictions work"));
    await pick("Move to Theory");
    await waitFor(async () => expect((await names()).at(-1)).toBe("How tide predictions work"));
  });

  it("removes a source with its highlights, and brings both back", async () => {
    await openSample();
    fireEvent.contextMenu(await row("How tide predictions work"));
    await pick("Remove from the list");
    await waitFor(async () => expect(await names()).toHaveLength(3));
    await press("Undo");
    await waitFor(async () => expect(await names()).toHaveLength(4));
    fireEvent.click(await screen.findByRole("radio", { name: "Highlights" }));
    await screen.findByText("The whole idea in one line.", { selector: ".rs-side *" });
  });
});

describe("reading", () => {
  const select = (words: string) => {
    const block = [...document.querySelectorAll("[data-block]")].find((b) =>
      b.textContent?.includes(words),
    );
    const walker = document.createTreeWalker(block as Node, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(words) ?? -1;
      if (at < 0) continue;
      getSelection()?.setBaseAndExtent(node, at, node, at + words.length);
    }
    fireEvent.pointerUp(block as Element);
  };

  it("highlights selected words, keeps a note and sends both to the notebook", async () => {
    await openSample();
    fireEvent.click(await row("Station data format"));
    await within(await text()).findByText(/A gap is an empty line/);
    // jsdom gives the selection to the editor beside this when that arrives, so try until it has.
    await waitFor(() => {
      select("Do not fill it with zeros");
      screen.getByRole("button", { name: "Highlight in green" });
    });
    await press("Highlight in green");
    await press("Note");
    const note = await screen.findByRole("textbox", { name: "Note on this highlight" });
    type(note, "Check the importer.");
    fireEvent.keyDown(note, { key: "Escape" });
    const mark = await button(
      /^Do not fill it with zeros, highlighted\. Note: Check the importer\./,
    );
    const made = highlightsOf(session.research.id ?? "").at(-1);
    expect(made).toMatchObject({ text: "Do not fill it with zeros", color: "green" });
    fireEvent.click(mark);
    await press("To notebook");
    await said(/in the notebook/);
    type Kept = { body: string; sources: { url: string; excerpt: string }[] };
    // The page it goes into is saved a moment later, as when someone types in it.
    await waitFor(() => {
      const pages = ask<Kept[]>("note_list", {
        ...{ ...inHarbour, notebookId: session.openNotebookId },
      });
      const cited = (p: Kept) => p.sources.find((s) => s.excerpt === made?.text);
      const page = pages.find(cited);
      expect(page?.body).toMatch(
        /> Do not fill it with zeros\[\^[a-z0-9]+\]\n\nCheck the importer\./,
      );
      expect(page && cited(page)?.url).toBe("https://data.example.net/stations/format");
    });
  });

  it("highlights by keyboard, changes the colour and deletes with undo", async () => {
    await openSample();
    fireEvent.click(await row("Station data format"));
    const article = await text();
    await within(article).findByText(/A gap is an empty line/);
    // The title of the page is not repeated, so the first step is to the first paragraph.
    fireEvent.keyDown(article, { key: "ArrowDown", altKey: true });
    fireEvent.keyDown(article, { key: "h" });
    await press("Rose");
    await waitFor(() =>
      expect(highlightsOf(session.research.id ?? "").at(-1)).toMatchObject({ color: "rose" }),
    );
    expect(highlightsOf(session.research.id ?? "").at(-1)?.text).toMatch(/^Every station file/);
    await press("Delete highlight");
    await waitFor(() => expect(highlightsOf(session.research.id ?? "")).toHaveLength(2));
    await press("Undo");
    await waitFor(() => expect(highlightsOf(session.research.id ?? "")).toHaveLength(3));
  });

  it("goes from the list of highlights to the words", async () => {
    await openSample();
    fireEvent.click(await screen.findByRole("radio", { name: "Highlights" }));
    const side = document.querySelector(".rs-side") as HTMLElement;
    fireEvent.click(await within(side).findByText(/^Weather\. A deep low/));
    const mark = await within(await text()).findByRole("button", { name: /^Weather/ });
    await waitFor(() => expect(document.activeElement).toBe(mark));
  });
});

describe("working with chosen sources", () => {
  it("reads two side by side, and asks for a comparison only on request", async () => {
    await openSample();
    await tick("How tide predictions work");
    expect(((await button("Compare")) as HTMLButtonElement).disabled).toBe(true);
    await tick("Station data format");
    await press("Compare");
    const pair = await screen.findByRole("region", { name: "Side by side" });
    await within(pair).findByText(/Two dozen waves are enough/);
    await within(pair).findByText(/A gap is an empty line/);
    expect(core.named("ask_start")).toHaveLength(0);
    await press("Compare with AI");
    await waitFor(() => expect(draft().text).toMatch(/^Compare these sources/));
    expect(draft().attachments).toHaveLength(2);
    expect(core.named("ask_start")).toHaveLength(0);
    await press("Take out Station data format");
    await screen.findByRole("region", { name: "How tide predictions work" });
  });

  it("puts them into the message with their labels", async () => {
    await openSample();
    await tick("How tide predictions work");
    await tick("rounding.md");
    fireEvent.click(
      within(await screen.findByRole("toolbar", { name: "2 sources chosen" })).getByRole("button", {
        name: "Ask",
      }),
    );
    await waitFor(() => expect(draft().attachments).toHaveLength(2));
    const going = draft().attachments as { label: string; source: { url: string } }[];
    expect(going.map((a) => a.label)).toEqual(["S1", "S2"]);
    expect(going[1]?.source.url).toMatch(/^nagi:source\//);
    expect(draft().text).toBe("");
  });

  it("says what did not fit", async () => {
    await openSample();
    const long = Array.from({ length: 300 }, (_, i) => ({
      ...{ id: `p${i + 1}`, kind: "paragraph", level: null, text: "Wave after wave. ".repeat(60) },
    }));
    ask("research_source_add", {
      ...{ ...inHarbour, researchId: session.research.id },
      source: {
        ...{ kind: "page", url: "https://long.example.org/", path: null, noteId: null },
        title: "Every wave there is",
        text: { capturedAt: 1, blocks: long, omitted: { truncated: false, frames: 0, fields: 0 } },
      },
    });
    await press("Bag");
    const bag = within(await screen.findByRole("region", { name: "Notebooks in this bag" }));
    fireEvent.click(await bag.findByRole("button", { name: /^Learning tides/ }));
    const side = document.querySelector(".rs-side") as HTMLElement;
    fireEvent.click(await within(side).findByRole("button", { name: "Why tides differ" }));
    await tick("Every wave there is");
    await tick("rounding.md");
    fireEvent.click(
      within(await screen.findByRole("toolbar", { name: "2 sources chosen" })).getByRole("button", {
        name: "Ask",
      }),
    );
    await screen.findByText(/Only the first part of “Every wave there is” goes along/);
    const sizes = draft().attachments.map((a) =>
      "blocks" in a ? a.blocks.reduce((n, b) => n + b.text.length, 0) : 0,
    );
    expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThan(200_000);
    expect(Math.min(...sizes)).toBeGreaterThan(0);
  });

  it("asks for a cited summary that waits in the notebook", async () => {
    await openSample();
    await press(/^Write a cited summary/);
    const dialog = within(await screen.findByRole("dialog"));
    // Who gets it, and every word of it, is there before anything is sent.
    await dialog.findByText(/These texts go to Claude Code/);
    fireEvent.click(await dialog.findByRole("checkbox", { name: /^rounding.md/ }));
    await waitFor(() => expect(dialog.queryByText(/Round to the nearest minute/)).toBeNull());
    await dialog.findByText(/Two dozen waves are enough[\s\S]*A gap is an empty line/);
    expect(core.named("ask_start")).toHaveLength(0);
    await press("Ask for the summary");
    await waitFor(() => expect(core.named("ask_start")).toHaveLength(1));
    const [sent] = core.named("ask_start") as unknown as { text: string; context: unknown[] }[];
    expect(sent?.text).toContain("What makes two harbours an hour apart?");
    expect(sent?.context).toHaveLength(3);
    const pages = ask<{ id: string; title: string; body: string }[]>("note_list", {
      ...{ ...inHarbour, notebookId: session.openNotebookId },
    });
    const page = pages.find((p) => p.title === "Summary: Why tides differ");
    // Nothing is written until the person accepts it.
    expect(page?.body).toBe("");
    expect(session.openNoteId).toBe(page?.id);
  });

  it("becomes a brief to build from that is not sent", async () => {
    await openSample();
    await press(/^Turn into a Build task/);
    await waitFor(() => expect(looking()?.items).toHaveLength(1));
    const [brief] = (looking()?.items ?? []) as unknown as { content: string }[];
    expect(brief?.content).toContain("# Why tides differ");
    expect(brief?.content).toContain("> The sea at any harbour rises");
    expect(brief?.content).toContain("The whole idea in one line.");
    expect(brief?.content).toContain("docs/rounding.md in this project");
    expect(core.named("agent_start")).toHaveLength(0);
    setLooking(null);
  });
});

describe("a citation of something kept", () => {
  it("opens a file at the words it was cited for", async () => {
    await openSample();
    const [cited] = ask<{ id: string; kind: string }[]>("research_source_list", {
      ...{ ...inHarbour, researchId: session.research.id },
    }).filter((s) => s.kind === "file");
    const { reveal } = await import("../conversation");
    await reveal({ url: `nagi:source/${cited?.id}`, text: "nearest minute" });
    expect((await within(await text()).findByText("nearest minute")).tagName).toBe("MARK");
  });
});

describe("the place", () => {
  it("is the same after a restart", async () => {
    await openSample();
    fireEvent.click(await row("Station data format"));
    await within(await text()).findByText(/A gap is an empty line/);
    saveSession();
    await waitFor(() => expect(core.named("session_save").length).toBeGreaterThan(0), {
      timeout: 4_000,
    });
    const saved = core.named("session_save").at(-1) as unknown as { state: typeof session };
    expect(saved.state.research).toMatchObject({
      ...{ id: session.research.id, view: "reader", sourceId: session.research.sourceId },
    });
  });

  it("gives way to a page and comes back", async () => {
    await openSample();
    fireEvent.click(await row("How tide predictions work"));
    await text();
    fireEvent.click(await screen.findByRole("radio", { name: "Tabs" }));
    fireEvent.click(await button(/^How tide predictions work/));
    await waitFor(() => expect(session.research.view).toBe("page"));
    expect(core.tabs.find((t) => t.id === session.activeTabId)?.url).toBe(TIDES);
    fireEvent.click(document.querySelector(".rs-side .rs-place") as HTMLElement);
    await screen.findByRole("heading", { name: "Why tides differ", level: 1 });
  });
});
