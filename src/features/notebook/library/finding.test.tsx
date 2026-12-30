// @vitest-environment jsdom
/** The map, the tags, today's page and bringing pages in, as they are used from the library. */
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Note, Notebook } from "../../../lib/contracts";
import { type Backend, backend, notebook, page, prepareDom, project } from "../test-backend";

vi.mock("../../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { open as chooseFolder } from "@tauri-apps/plugin-dialog";
import { session, setSession, setWorkspace } from "../../../lib/app-state";
import { call } from "../../../lib/ipc";
import { closeMenu, dismissToast, MenuHost, ToastHost } from "../../../ui";
import { clearCards, setShownTag, shownTag, showTag } from "../cards";
import { leaveProject, loadNotebooks } from "../pages";
import { Library } from "./Library";

prepareDom();
// There is nothing to draw on, and jsdom would say so each time.
HTMLCanvasElement.prototype.getContext = (() => null) as never;

const link = (id: string) => `[x](nagi:note/${id})`;
const BOOKS = () => [notebook("a", "w1", "Harbour"), notebook("b", "w1", "Lamps")];
const NOTES = () => [
  page("n1", `A sill. #sea/harbour ${link("n2")}`, { title: "Sill", notebookId: "a" }),
  page("n2", "Water. #sea #sill", { title: "Tides", notebookId: "a", updatedAt: 9 }),
  page("n3", `Red. #light ${link("n2")}`, { title: "Colour", notebookId: "b" }),
  page("n4", "White. #Sea", { title: "White light", notebookId: "b" }),
];

let side: Backend;
async function show(books: Notebook[] = BOOKS(), notes: Note[] = NOTES()) {
  side = backend(books, notes);
  vi.mocked(call).mockImplementation((async (command: string, args = {}) =>
    command === "note_search"
      ? notes.filter((n) =>
          n.body.toLowerCase().includes(String((args as { query: string }).query)),
        )
      : side.call(command, args as Record<string, unknown>)) as unknown as typeof call);
  setWorkspace(project("w1"));
  const opened: [string, string | undefined][] = [];
  render(() => (
    <>
      <Library workspaceId="w1" compact={false} onOpen={(b, n) => opened.push([b, n])} />
      <MenuHost />
      <ToastHost />
    </>
  ));
  await loadNotebooks("w1");
  return opened;
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const field = () => screen.getByRole("textbox", { name: "Search all pages" });
const found = (name: RegExp) =>
  within(screen.getByRole("list", { name }))
    .getAllByRole("button")
    .map((b) => b.querySelector("strong")?.textContent);

beforeEach(() => {
  leaveProject("another");
  clearCards();
  setShownTag(null);
  localStorage.clear();
  closeMenu();
  dismissToast();
  setSession({ openNotebookId: null, openNoteId: null });
  vi.mocked(chooseFolder).mockReset();
});

describe("tags", () => {
  const tags = () =>
    within(screen.getByRole("list", { name: "Tags" }))
      .getAllByRole("button")
      .map((b) => b.textContent);

  it("are in one row with the most used first, and one of them shows its pages", async () => {
    const opened = await show();
    await screen.findByRole("list", { name: "Tags" });
    expect(tags()).toEqual(["#sea", "#light", "#sea/harbour", "#sill"]);
    press("#sea");
    // Newest first, with the tags below it and whatever the case.
    expect(found(/Pages with #sea/)).toEqual(["Tides", "Sill", "White light"]);
    expect(screen.queryByRole("button", { name: /^Harbour, / })).toBeNull();
    press(/^Sill/);
    expect(opened).toEqual([["a", "n1"]]);
    press("#sea");
    expect(screen.getByRole("button", { name: /^Harbour, / })).toBeTruthy();
  });

  it("limit a search, which goes on without them", async () => {
    await show();
    await screen.findByRole("list", { name: "Tags" });
    press("#sea");
    fireEvent.input(field(), { target: { value: "w" } });
    await waitFor(() => expect(found(/Pages found/)).toEqual(["Tides", "White light"]));
    fireEvent.input(field(), { target: { value: "red" } });
    expect(await screen.findByText(/Nothing found for “red” in pages with #sea\./)).toBeTruthy();
    press("#sea");
    await waitFor(() => expect(found(/Pages found/)).toEqual(["Colour"]));
  });

  it("are cleared by Escape after the words, and by choosing a view", async () => {
    await show();
    await screen.findByRole("list", { name: "Tags" });
    press("#sea");
    fireEvent.input(field(), { target: { value: "w" } });
    fireEvent.keyDown(field(), { key: "Escape" });
    expect([(field() as HTMLInputElement).value, shownTag()]).toEqual(["", "sea"]);
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(shownTag()).toBeNull();
    press("#light");
    fireEvent.click(screen.getByRole("radio", { name: "Covers" }));
    expect(shownTag()).toBeNull();
  });

  it("can be chosen from anywhere, and are forgotten with the project", async () => {
    await show();
    setSession({ openNotebookId: "a", openNoteId: "n1" });
    showTag("sea/harbour");
    expect(session.openNotebookId).toBeNull();
    await waitFor(() => expect(found(/Pages with #sea\/harbour/)).toEqual(["Sill"]));
    showTag("nowhere");
    expect(await screen.findByText(/No page has #nowhere/)).toBeTruthy();
    expect(tags()[0]).toBe("#nowhere");
    leaveProject("w2");
    expect(shownTag()).toBeNull();
  });

  it("that do not fit are in a menu with how many pages they have", async () => {
    // jsdom has no layout, so say that two of them fit in the line.
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return [...(this.parentElement?.children ?? [])].indexOf(this) < 2 ? 0 : 30;
    });
    await show();
    press(await screen.findByRole("button", { name: "More tags" }).then(() => "More tags"));
    const rows = within(await screen.findByRole("menu", { name: "More tags" }));
    expect(rows.getAllByRole("menuitem").map((r) => r.textContent)).toEqual([
      "#sea/harbour1 page",
      "#sill1 page",
    ]);
    fireEvent.click(rows.getAllByRole("menuitem")[1] as HTMLElement);
    await waitFor(() => expect(tags()[0]).toBe("#sill"));
    expect(found(/Pages with #sill/)).toEqual(["Tides"]);
    vi.restoreAllMocks();
  });

  it("have no row when there are none", async () => {
    await show(BOOKS(), [page("n1", "Plain", { notebookId: "a" })]);
    await waitFor(() => expect(side.called("note_cards")).toHaveLength(1));
    expect(screen.queryByRole("list", { name: "Tags" })).toBeNull();
  });
});

describe("the map", () => {
  const map = () => fireEvent.click(screen.getByRole("radio", { name: "Map" }));
  const list = () => screen.findByRole("listbox", { name: "Pages on the map" });
  const here = (el: HTMLElement) =>
    document.getElementById(el.getAttribute("aria-activedescendant") ?? "")?.textContent;

  it("has a list of the same pages for the keyboard, with their links in words", async () => {
    const opened = await show();
    map();
    const pages = await list();
    pages.focus();
    expect(here(pages)).toBe("Sill, in Harbour, linked with Tides");
    fireEvent.keyDown(pages, { key: "ArrowDown" });
    expect(here(pages)).toBe("Tides, in Harbour, linked with Sill, Colour");
    expect(document.querySelector(".map-foot")?.textContent).toContain("linked with 2 pages");
    fireEvent.keyDown(pages, { key: "w" });
    expect(here(pages)).toBe("White light, in Lamps, no links");
    fireEvent.keyDown(pages, { key: "Enter" });
    expect(opened).toEqual([["b", "n4"]]);
    pages.blur();
    expect(document.querySelector(".map-foot")?.textContent).toContain("4 pages, 2 links");
  });

  it("is there again the next time", async () => {
    await show();
    map();
    expect(localStorage.getItem("nagi.notebooks.view")).toBe("map");
  });

  it("leaves out templates", async () => {
    await show();
    await side.call("note_set_template", { id: "n4", template: true });
    await loadNotebooks("w1");
    map();
    await list();
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(3));
  });

  it("says how links are made when there are none", async () => {
    await show(BOOKS(), [page("n1", "Plain", { notebookId: "a" })]);
    map();
    expect(await screen.findByText("No links yet")).toBeTruthy();
    expect(screen.getByText(/Type \[\[ in a page/)).toBeTruthy();
    expect(await list()).toBeTruthy();
  });

  it("gives a screen reader only the pages around the chosen one of very many", async () => {
    const many = Array.from({ length: 900 }, (_, i) =>
      page(`m${i}`, "", { title: `Page ${i + 1}`, notebookId: "a" }),
    );
    await show(BOOKS(), many);
    map();
    const pages = await list();
    pages.focus();
    fireEvent.keyDown(pages, { key: "End" });
    expect(here(pages)).toContain("Page 900");
    const shown = screen.getAllByRole("option");
    expect(shown.length).toBeLessThan(150);
    expect(shown.at(-1)?.getAttribute("aria-posinset")).toBe("900");
    expect(shown.at(-1)?.getAttribute("aria-setsize")).toBe("900");
  });

  it("can try again when the pages could not be read", async () => {
    await show();
    clearCards();
    side.failing.add("note_cards");
    map();
    expect((await screen.findByRole("alert")).textContent).toContain("could not be read");
    side.failing.clear();
    press("Try again");
    expect(await list()).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("today, import and export", () => {
  it("opens the page of today", async () => {
    await show();
    await screen.findByRole("button", { name: "Today" });
    press("Today");
    await waitFor(() => expect(session.openNoteId).toMatch(/^day-/));
    expect(session.openNotebookId).toBe("daily");
  });

  it("brings a folder in and exports everything from the menu", async () => {
    vi.mocked(chooseFolder).mockResolvedValue("C:/vault");
    await show();
    await screen.findByRole("button", { name: "Today" });
    press("More for all notebooks");
    expect(screen.getByText("From Obsidian, Notion or another app")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /Import a folder of Markdown…/ }));
    await waitFor(() =>
      expect(side.called("note_import")).toEqual([{ workspaceId: "w1", directory: "C:/vault" }]),
    );
    vi.mocked(chooseFolder).mockResolvedValue("C:/export.zip");
    press("More for all notebooks");
    fireEvent.click(screen.getByRole("menuitem", { name: /Import a Notion export…/ }));
    await waitFor(() =>
      expect(side.called("note_import")[1]).toEqual({
        ...{ workspaceId: "w1", directory: "C:/export.zip" },
      }),
    );
    press("More for all notebooks");
    fireEvent.click(screen.getByRole("menuitem", { name: /Export all notebooks…/ }));
    await waitFor(() => expect(side.called("note_export")[0]).toMatchObject({ notebookId: null }));
  });

  it("offers the import when there is no notebook yet", async () => {
    vi.mocked(chooseFolder).mockResolvedValue(null);
    await show([], []);
    expect(screen.queryByRole("button", { name: "Today" })).toBeNull();
    press("Import a folder…");
    await waitFor(() => expect(chooseFolder).toHaveBeenCalledTimes(1));
    expect(side.called("note_import")).toEqual([]);
  });
});
