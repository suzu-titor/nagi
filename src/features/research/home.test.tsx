// @vitest-environment jsdom
/** The home of Research: the question, the notebooks under it, and the sidebar beside it. */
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
import type { ThreadDraft } from "../../lib/contracts";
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
const { clearQuestion, flushQuestion, question, questionAgain } = await import("./question");
const { goHome } = await import("./place");
const { buildPrompt } = await import("../conversation/turn");
const { NAME_IT } = await import("../conversation/cover-line");

const field = () => screen.findByRole("textbox", { name: "Your question" });
const addTabs = async (...names: RegExp[]) => {
  await press("Add to your question");
  await pick("Open tabs…");
  const dialog = within(await screen.findByRole("dialog"));
  for (const name of names) fireEvent.click(await dialog.findByRole("checkbox", { name }));
  fireEvent.click(dialog.getByRole("button", { name: /^Add \d page/ }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
};
const goesAlong = (count: number) =>
  waitFor(() => {
    const list = screen.queryByRole("list", { name: "Goes with this question" });
    expect(list?.querySelector(".rs-reading") ?? null).toBeNull();
    expect(list?.children.length ?? 0).toBe(count);
  });
const sent = () =>
  core.named("ask_start") as unknown as {
    text: string;
    threadId: string;
    context: ThreadDraft["attachments"];
  }[];
const researches = () =>
  ask<{ id: string; title: string; question: string; threadId: string }[]>(
    "research_list",
    inHarbour,
  );
const recent = () => screen.findByRole("region", { name: "Recent notebooks" });
const side = () => within(document.querySelector(".rs-side") as HTMLElement);

beforeEach(() => {
  core.reset();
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
  await closeWorkspace();
});

describe("asking", () => {
  it("makes a research of a plain question and asks it", async () => {
    await open(false);
    const box = await field();
    expect((await button("Start research")).hasAttribute("disabled")).toBe(true);
    fireEvent.click(await button("Search the web"));
    type(box, "When does the sill dry? I need it for the crossing in May.");
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect(core.named("research_create")).toHaveLength(0);
    await waitFor(async () => expect((await button("Ask")).hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByRole("heading", { name: "When does the sill dry?", level: 1 });
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]?.text).toBe("When does the sill dry? I need it for the crossing in May.");
    expect(sent()[0]?.context).toEqual([]);
    const [made] = researches();
    expect(made?.threadId).toBe(sent()[0]?.threadId);
    expect(session.panels.research.rightPanel).toBe("agent");
    // Asked is asked: the field is empty again.
    expect(question.text).toBe("");
  });

  it("takes open tabs along, and sends the words that were shown", async () => {
    await open(false);
    await addTabs(/^How tide predictions work/, /^The harbour sill/);
    await goesAlong(2);
    await press("Start with");
    await pick("Compare");
    await press("Show exactly what will be sent");
    const shown = await waitFor(() => {
      const text = document.querySelector(".rs-question-box .cv-box")?.textContent ?? "";
      expect(text).toContain("The sill dries at low water.");
      return text;
    });
    fireEvent.keyDown(await field(), { key: "Enter" });
    await waitFor(() => expect(sent()).toHaveLength(1));
    const [message] = sent();
    expect(message?.context).toHaveLength(2);
    expect(shown).toContain(buildPrompt((message?.text ?? "") + NAME_IT, message?.context ?? []));
    // Both are sources of the research now, and the answer can point into them.
    const sources = ask<{ id: string; title: string }[]>("research_source_list", {
      ...{ ...inHarbour, researchId: researches()[0]?.id },
    });
    expect(sources.map((s) => s.title)).toEqual(["How tide predictions work", "The harbour sill"]);
    expect((message?.context ?? []).map((c) => ("source" in c ? c.source.title : ""))).toEqual(
      sources.map((s) => s.title),
    );
    expect(researches()[0]?.title).toMatch(/^Comparing How tide predictions work and 1 more$/);
  });

  it("says what a way of starting still needs", async () => {
    await open(false);
    await press("Start with");
    await pick("Compare");
    await screen.findByText(/Add what this is about first/);
    await addTabs(/^The harbour sill/);
    await screen.findByText(/Comparing needs one more source/);
    expect((await button("Ask")).hasAttribute("disabled")).toBe(true);
  });

  it("takes a file and a whole notebook", async () => {
    await open(true);
    await field();
    await press("Add to your question");
    await pick("File from this project…");
    fireEvent.click(await button("docs"));
    fireEvent.click(await button("stations.md"));
    await goesAlong(1);
    await press("Add to your question");
    await pick("Notebook…");
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.click(await dialog.findByRole("button", { name: /^Learning tides/ }));
    await goesAlong(2);
    const inside = question.chosen[1]?.sources ?? [];
    expect(inside.length).toBeGreaterThan(1);
    expect(inside.every((s) => s.kind === "note")).toBe(true);
    await press("Leave out stations.md");
    await goesAlong(1);
  });

  it("takes an address, opened in a tab behind", async () => {
    await open(false);
    const url = "https://moon.example.org/phases";
    core.pages[url] = { title: "Phases of the moon", text: ["The moon pulls the sea."] };
    await press("Add to your question");
    await pick("Address…");
    const dialog = within(await screen.findByRole("dialog"));
    const address = await dialog.findByRole("textbox", { name: "Web address" });
    type(address, "not an address");
    fireEvent.click(dialog.getByRole("button", { name: "Add" }));
    await dialog.findByRole("alert");
    expect(question.chosen).toHaveLength(0);
    type(address, "moon.example.org/phases");
    fireEvent.click(dialog.getByRole("button", { name: "Add" }));
    await goesAlong(1);
    const [source] = question.chosen[0]?.sources ?? [];
    expect(source).toMatchObject({ kind: "page", url, title: "Phases of the moon" });
    expect(source?.text.blocks.map((b) => b.text)).toEqual(["The moon pulls the sea."]);
    expect(core.tabs.filter((t) => t.url === url)).toHaveLength(1);
    expect(session.layout).toBe("research");
  });

  it("takes a saved source with the text that was kept", async () => {
    await open(true);
    await field();
    await press("Add to your question");
    await pick("Saved source…");
    const dialog = within(await screen.findByRole("dialog"));
    type(await dialog.findByRole("textbox", { name: "Find a source" }), "colour");
    fireEvent.click(await dialog.findByRole("button", { name: /^Colour at night/ }));
    await goesAlong(1);
    const [source] = question.chosen[0]?.sources ?? [];
    expect(source).toMatchObject({ kind: "page", title: "Colour at night" });
    expect(source?.text.blocks[0]?.text).toBe("Red keeps night vision. White does not.");
  });

  it("keeps an unsent question with what goes along", async () => {
    await open(false);
    type(await field(), "What is left to find out");
    await addTabs(/^The harbour sill/);
    await goesAlong(1);
    await flushQuestion();
    const draft = ask<typeof question>("research_draft", inHarbour);
    expect(draft).toMatchObject({ text: "What is left to find out" });
    expect(draft.chosen[0]?.sources[0]?.text.blocks.length).toBeGreaterThan(0);
  });

  it("leaves nothing half made when the start fails", async () => {
    await open(false);
    fireEvent.click(await button("Search the web"));
    type(await field(), "Will this work?");
    core.refuse.thread_create = "The disk is full.";
    await waitFor(async () => expect((await button("Ask")).hasAttribute("disabled")).toBe(false));
    await press("Ask");
    await screen.findByText("The disk is full.", { selector: ".ui-toast *" });
    expect(researches()).toEqual([]);
    expect(ask("notebook_list", inHarbour)).toEqual([]);
    expect(question.text).toBe("Will this work?");
    core.refuse.thread_create = "";
  });
});

describe("the notebooks", () => {
  it("show the first lines of the page that was changed last", async () => {
    await open(true);
    const row = within(await recent());
    const open_ = await row.findByRole("button", { name: /^Learning tides/ });
    await waitFor(() =>
      expect(open_.querySelector(".out-ink b")?.textContent).toBe("How a prediction is made"),
    );
    const kinds = [...open_.querySelectorAll(".out-ink [data-kind]")].map((n) =>
      n.getAttribute("data-kind"),
    );
    expect(kinds).toContain("quote");
    expect(kinds).toContain("heading");
    // The marks of Markdown and of citations are no words of the page.
    expect(open_.querySelector(".out-ink")?.textContent).not.toMatch(/[#>]|\[\^/);
    expect(row.getAllByRole("listitem").length).toBeLessThanOrEqual(4);
  });

  it("open at that page, over the home, and close into it", async () => {
    await open(true);
    fireEvent.click(await within(await recent()).findByRole("button", { name: /^Field trips/ }));
    expect(session.notebookFull).toBe(true);
    await screen.findByDisplayValue("What to bring");
    expect(document.querySelector("[data-leaving]")).toBeNull();
    type(screen.getByDisplayValue("What to bring"), "What to carry");
    await press("Hide notebook");
    const back = await within(await recent()).findByRole("button", { name: /^Field trips/ });
    // What was just written there is on its picture.
    await waitFor(() =>
      expect(back.querySelector(".out-ink b")?.textContent).toBe("What to carry"),
    );
    expect(document.querySelector<HTMLElement>(".sh-center")?.hidden).toBe(false);
  });

  it("have a menu that stars, changes and deletes", async () => {
    await open(true);
    const row = within(await recent());
    fireEvent.click(await row.findByRole("button", { name: "More for Field trips" }));
    await pick("Add to favorites");
    fireEvent.click(side().getByRole("button", { name: "Favorites" }));
    await screen.findByRole("heading", { name: "Favorites", level: 1 });
    await screen.findByRole("button", { name: /^Field trips.*Edited/ });
    await press("More for Field trips");
    await pick("Edit title and cover");
    type(await screen.findByLabelText("Title"), "Walks");
    fireEvent.submit(document.querySelector("dialog form") as HTMLFormElement);
    await screen.findByRole("button", { name: /^Walks.*Edited/ });
    await press("More for Walks");
    await pick("Delete notebook");
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete notebook" }),
    );
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Walks/ })).toBeNull());
    await press("Undo");
    await screen.findByRole("button", { name: /^Walks.*Edited/ });
  });

  it("are all in the library behind View all", async () => {
    await open(true);
    await recent();
    await press("View all");
    await screen.findByRole("region", { name: "Notebooks" });
    expect(session).toMatchObject({ notebookFull: true, openNotebookId: null });
    expect(side().getByRole("button", { name: "Notebooks" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });
});

describe("the sidebar", () => {
  it("begins, finds, and folds the tabs", async () => {
    await open(true);
    await recent();
    expect((await button("Tabs")).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(side().getByRole("button", { name: "Sources" }));
    type(await screen.findByRole("searchbox", { name: "Find a source" }), "colour");
    const main = document.querySelector(".rs-documents") as HTMLElement;
    await waitFor(() => expect(within(main).getAllByRole("listitem")).toHaveLength(1));
    fireEvent.click(side().getByRole("button", { name: "New research" }));
    await waitFor(async () => expect(document.activeElement).toBe(await field()));
    fireEvent.click(side().getByRole("button", { name: "Search" }));
    const find = await screen.findByRole("combobox", { name: /^Search research/ });
    type(find, "why tides");
    fireEvent.keyDown(find, { key: "Enter" });
    await screen.findByRole("heading", { name: "Why tides differ", level: 1 });
  });

  it("looks for words in every page", async () => {
    await open(true);
    await recent();
    fireEvent.click(side().getByRole("button", { name: "Search" }));
    const find = await screen.findByRole("combobox", { name: /^Search research/ });
    type(find, "estuary");
    fireEvent.click(await screen.findByRole("option", { name: /every page/ }));
    await waitFor(() =>
      expect(document.querySelector<HTMLInputElement>(".nb-library input")?.value).toBe("estuary"),
    );
    await screen.findByText("1 page found");
  });
});

describe("a question that was written in another window", () => {
  it("is here when Research comes back", async () => {
    await open(false);
    type(await field(), "First words");
    await flushQuestion();
    const draft = { ...ask<object>("research_draft", inHarbour), text: "Newer words" };
    ask("research_save_draft", { ...inHarbour, draft });
    await questionAgain();
    await waitFor(async () =>
      expect(((await field()) as HTMLTextAreaElement).value).toBe("Newer words"),
    );
    clearQuestion();
  });
});
