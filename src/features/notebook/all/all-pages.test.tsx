// @vitest-environment jsdom
/** The pages of a notebook as a table and as a board, on the stand-in for the native side. */
import { fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Field, Notebook } from "../../../lib/contracts";
import { notebook, page, prepareDom } from "../test-backend";

vi.mock("../../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../../lib/ipc")>()),
  call: vi.fn(),
}));

import { session, setSession } from "../../../lib/app-state";
import { cards, clearCards } from "../cards";
import { ALL_PAGES } from "../linked";
import { ids, showPane } from "../test-pane";

prepareDom();
beforeEach(clearCards);

const status: Field = {
  ...{ id: "status01", name: "Status", kind: "choice" },
  options: [
    { id: "todo0001", name: "To do", color: "slate" },
    { id: "done0001", name: "Done", color: "green" },
  ],
};
const count: Field = { id: "count001", name: "Count", kind: "number", options: [] };

async function show(patch: Partial<Notebook> = {}, titles = ["Cove", "Anchor", "Bay"]) {
  const { b } = ids();
  const book = { ...notebook(b), fields: [status, count], ...patch };
  const notes = titles.map((title, position) =>
    page(`${b}-${title}`, "", { notebookId: b, title, position }),
  );
  const pane = showPane([book], notes, { book: b, note: ALL_PAGES });
  await screen.findByRole("heading", { name: "All pages" });
  const values = async (all: Record<string, Record<string, string | number>>) => {
    for (const [title, props] of Object.entries(all)) {
      for (const [fieldId, value] of Object.entries(props)) {
        await pane.native.call("note_set_prop", { id: `${b}-${title}`, fieldId, value });
      }
    }
    setSession({ openNotebookId: null, openNoteId: null });
    clearCards();
    setSession({ openNotebookId: b, openNoteId: ALL_PAGES });
    await waitFor(() => expect(cards.length).toBe(titles.length));
  };
  return { ...pane, b, id: (title: string) => `${b}-${title}`, values };
}
/** The names of pages are in the list beside it too. */
const named = async (name: string) => {
  const area = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(":is(.al-table, .al-board)");
    if (!found) throw new Error("Nothing is shown yet.");
    return found;
  });
  return within(area).findByRole("button", { name });
};
const titles = () =>
  screen
    .getAllByRole("rowheader")
    .sort((a, b) => at(a) - at(b))
    .map((cell) => cell.querySelector(".al-open")?.textContent);
/** The order in the document is not the one on screen, where every row has its own place. */
const at = (cell: HTMLElement) => Number(cell.closest("[data-row]")?.getAttribute("aria-rowindex"));
const choose = async (button: HTMLElement, item: string) => {
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole("menuitemradio", { name: item }));
};
const columnOf = (name: string) => screen.getByRole("region", { name });

describe("the table", () => {
  it("sorts by any column and keeps the way it is arranged", async () => {
    const { native, b, values } = await show();
    await values({ Cove: { count001: 2 }, Bay: { count001: 10 } });
    await waitFor(() => expect(titles()).toEqual(["Cove", "Anchor", "Bay"]));
    await choose(screen.getByRole("button", { name: "Title" }), "Sort up");
    expect(titles()).toEqual(["Anchor", "Bay", "Cove"]);
    await choose(screen.getByRole("button", { name: "Count" }), "Sort down");
    expect(titles()).toEqual(["Bay", "Cove", "Anchor"]);
    await waitFor(() =>
      expect(native.called("notebook_set_arrangement").at(-1)).toMatchObject({
        id: b,
        arrangement: { sort: "count001", down: true },
      }),
    );
  });

  it("finds pages by their words, and says so when there are none", async () => {
    await show();
    await waitFor(() => expect(titles()).toHaveLength(3));
    const field = screen.getByRole("searchbox", { name: "Filter pages" });
    fireEvent.input(field, { target: { value: "a" } });
    expect(titles()).toEqual(["Anchor", "Bay"]);
    screen.getByText("2 of 3");
    fireEvent.input(field, { target: { value: "zebra" } });
    screen.getByText("No page has “zebra” in its title, tags or values.");
    fireEvent.click(screen.getByRole("button", { name: "Clear the filter" }));
    expect(titles()).toHaveLength(3);
  });

  it("is walked with arrow keys, edited in the cell and left with Tab for the next one", async () => {
    const { native, id } = await show();
    const first = await named("Cove");
    expect(first.tabIndex).toBe(0);
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement as Element, { key: "End" });
    fireEvent.keyDown(document.activeElement as Element, { key: "Home" });
    expect(document.activeElement?.textContent).toBe("Anchor");
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowRight" });
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowRight" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Count: empty");
    fireEvent.click(document.activeElement as Element);
    const line = screen.getByRole("textbox", { name: "Count" });
    fireEvent.input(line, { target: { value: "12" } });
    fireEvent.keyDown(line, { key: "Tab" });
    await waitFor(() =>
      expect(native.called("note_set_prop").at(-1)).toMatchObject({ id: id("Anchor"), value: 12 }),
    );
    const cell = document.activeElement?.closest<HTMLElement>("[data-column]");
    expect(cell?.dataset.column).toBe("tags");
    expect(cell?.closest<HTMLElement>("[data-row]")?.dataset.row).toBe(id("Anchor"));
  });

  it("adds a page at the end, whatever it is sorted by, and names it there", async () => {
    const { native, b } = await show({ arrangement: { sort: "title" } });
    await waitFor(() => expect(titles()).toEqual(["Anchor", "Bay", "Cove"]));
    const button = screen.getAllByRole("button", { name: "New page" }).at(-1);
    fireEvent.click(button as HTMLElement);
    const line = await screen.findByRole("textbox", { name: "Page title" });
    await waitFor(() => expect(document.activeElement).toBe(line));
    fireEvent.input(line, { target: { value: "Aardvark" } });
    fireEvent.keyDown(line, { key: "Enter" });
    expect(titles()).toEqual(["Anchor", "Bay", "Cove", "Aardvark"]);
    expect(native.called("note_create")[0]).toMatchObject({ notebookId: b });
    await waitFor(() =>
      expect(native.called("note_update").at(-1)).toMatchObject({ title: "Aardvark" }),
    );
  });

  it("opens a page", async () => {
    const { id } = await show();
    fireEvent.click(await named("Bay"));
    expect(session.openNoteId).toBe(id("Bay"));
  });

  it("draws only the rows in sight of hundreds of pages", async () => {
    await show(
      {},
      Array.from({ length: 300 }, (_, i) => `Page ${i}`),
    );
    await named("Page 0");
    expect(screen.getAllByRole("rowheader").length).toBeLessThan(80);
    const grid = screen.getByRole("grid");
    expect(grid.getAttribute("aria-rowcount")).toBe("302");
    (await named("Page 0")).focus();
    fireEvent.keyDown(document.activeElement as Element, { key: "End", ctrlKey: true });
    expect(document.activeElement?.textContent).toBe("Page 299");
  });
});

describe("the board", () => {
  const board = { arrangement: { view: "board" } } as const;

  it("has a column for each option and one for pages that have none", async () => {
    const { values } = await show(board);
    await values({ Cove: { status01: "todo0001" }, Bay: { status01: "todo0001" } });
    await waitFor(() => within(columnOf("To do")).getByRole("button", { name: "Bay" }));
    expect(screen.getAllByRole("region").map((c) => c.getAttribute("aria-label"))).toEqual(
      expect.arrayContaining(["No Status", "To do", "Done"]),
    );
    within(columnOf("To do")).getByText("2");
    within(columnOf("No Status")).getByRole("button", { name: "Anchor" });
  });

  it("moves a card with Ctrl, Shift and an arrow key, and the keyboard goes along", async () => {
    const { native, id } = await show(board);
    const card = await named("Cove");
    card.focus();
    fireEvent.keyDown(card, { key: "ArrowRight", ctrlKey: true, shiftKey: true });
    const moved = within(columnOf("To do")).getByRole("button", { name: "Cove" });
    expect(document.activeElement).toBe(moved);
    screen.getByText("Moved to To do");
    fireEvent.keyDown(moved, { key: "ArrowLeft", ctrlKey: true, shiftKey: true });
    within(columnOf("No Status")).getByRole("button", { name: "Cove" });
    await waitFor(() =>
      expect(native.called("note_set_prop")).toMatchObject([
        { id: id("Cove"), fieldId: "status01", value: "todo0001" },
        { id: id("Cove"), fieldId: "status01", value: null },
      ]),
    );
  });

  it("moves a card from its menu and by dragging it", async () => {
    await show(board);
    fireEvent.click(await screen.findByRole("button", { name: "More for Bay" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /^Done/ }));
    const card = within(columnOf("Done")).getByRole("button", { name: "Bay" });
    fireEvent.dragStart(card.closest("li") as Element);
    await new Promise((done) => setTimeout(done, 5));
    fireEvent.dragOver(columnOf("To do"));
    fireEvent.drop(columnOf("To do"));
    within(columnOf("To do")).getByRole("button", { name: "Bay" });
  });

  it("puts a card back when the move cannot be saved", async () => {
    const { native } = await show(board);
    const card = await named("Cove");
    native.failing.add("note_set_prop");
    card.focus();
    fireEvent.keyDown(card, { key: "ArrowRight", ctrlKey: true, shiftKey: true });
    await screen.findByText("The disk is full.");
    within(columnOf("No Status")).getByRole("button", { name: "Cove" });
  });

  it("gives a new page the value of its column", async () => {
    const { native } = await show(board);
    fireEvent.click(await screen.findByRole("button", { name: "New page in Done" }));
    await within(columnOf("Done")).findByRole("textbox", { name: "Page title" });
    await waitFor(() =>
      expect(native.called("note_set_prop").at(-1)).toMatchObject({ value: "done0001" }),
    );
  });

  it("offers Status when there is nothing to make columns from", async () => {
    const { native, b } = await show({ ...board, fields: [count] });
    fireEvent.click(await screen.findByRole("button", { name: "Add Status" }));
    await screen.findByRole("region", { name: "Doing" });
    const saved = native.books.find((x) => x.id === b);
    expect(saved?.fields.map((f) => f.name)).toEqual(["Count", "Status"]);
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(
      expect.arrayContaining(["No Status", "To do", "Doing", "Done"]),
    );
  });
});
