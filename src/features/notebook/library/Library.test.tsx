// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Note, Notebook } from "../../../lib/contracts";
import { backend, notebook, page, prepareDom, project } from "../test-backend";

vi.mock("../../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../../lib/ipc")>()),
  call: vi.fn(),
}));

// Making a picture small needs a real canvas. The desktop test covers it.
vi.mock("./pictures", async (original) => ({
  ...(await original<typeof import("./pictures")>()),
  smallPicture: vi.fn(),
}));

import { setWorkspace } from "../../../lib/app-state";
import { call } from "../../../lib/ipc";
import { closeMenu, dismissToast, MenuHost, ToastHost } from "../../../ui";
import { loadNotebooks } from "../pages";
import { Library } from "./Library";
import { smallPicture } from "./pictures";

prepareDom();

const book = (id: string, title: string, patch: Partial<Notebook> = {}): Notebook => ({
  ...notebook(id, "w1", title),
  updatedAt: Date.now(),
  ...patch,
});

/** The shared stand-in, with what only the library asks of the native side. */
function native(books: Notebook[], notes: Note[]) {
  const shared = backend(books, notes);
  const gone = new Map<string, Notebook>();
  // biome-ignore lint/suspicious/noExplicitAny: each command has its own arguments
  const own: Record<string, (a: any) => unknown> = {
    notebook_update: (a) => {
      const found = books.find((b) => b.id === a.id) as Notebook;
      return Object.assign(found, { title: a.title, color: a.color, symbol: a.symbol });
    },
    notebook_delete: (a) => {
      const at = books.findIndex((b) => b.id === a.id);
      gone.set(a.id, books.splice(at, 1)[0] as Notebook);
      return null;
    },
    notebook_restore: (a) => {
      books.push(gone.get(a.id) as Notebook);
      return gone.get(a.id);
    },
    notebook_set_picture: (a) =>
      Object.assign(books.find((b) => b.id === a.id) as Notebook, { picture: "p" }),
    notebook_picture: () => null,
    note_search: (a) =>
      notes.filter((n) =>
        `${n.title}\n${n.body}`.toLowerCase().includes(String(a.query).toLowerCase()),
      ),
  };
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  vi.mocked(call).mockImplementation((async (command: string, args = {}) => {
    calls.push({ command, args: structuredClone(args as Record<string, unknown>) });
    const answer = own[command];
    if (!answer) return shared.call(command, args as Record<string, unknown>);
    if (shared.failing.has(command)) return shared.call(command, args as Record<string, unknown>);
    return structuredClone(answer(args));
  }) as unknown as typeof call);
  return {
    failing: shared.failing,
    called: (command: string) => calls.filter((c) => c.command === command).map((c) => c.args),
  };
}

const HARBOUR = () => [
  book("a", "Harbour tides", { pages: 14, color: "blue", symbol: "wave" }),
  book("b", "Lights and signals", { pages: 34, color: "amber", symbol: "lamp" }),
  book("c", "Night watch", { pages: 1, color: "slate", symbol: "star" }),
];

async function show(books: Notebook[] = HARBOUR(), notes: Note[] = [], onClose?: () => void) {
  const side = native(books, notes);
  setWorkspace(project("w1"));
  await loadNotebooks("w1");
  const opened: [string, string | undefined][] = [];
  const view = render(() => (
    <>
      <Library
        workspaceId="w1"
        compact={false}
        onClose={onClose}
        onOpen={(b, n) => opened.push([b, n])}
      />
      <MenuHost />
      <ToastHost />
    </>
  ));
  return { side, opened, view };
}

const shelf = (name: string) => screen.getByRole("button", { name });
const key = (key: string, more: Partial<KeyboardEvent> = {}) =>
  fireEvent.keyDown(document.activeElement as Element, { key, ...more });
const type = (field: HTMLElement, value: string) => fireEvent.input(field, { target: { value } });
/** jsdom has no layout, so say how many books fit in a row. */
const rows = (columns: number) => {
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    const all = [...(this.parentElement?.children ?? [])];
    return Math.floor(all.indexOf(this) / columns) * 100;
  });
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(call).mockReset();
  localStorage.clear();
  closeMenu();
  dismissToast();
});

describe("the books", () => {
  it("says the title and the number of pages, and opens on a click", async () => {
    const { opened } = await show();
    expect(shelf("Harbour tides, 14 pages")).toBeTruthy();
    expect(shelf("Night watch, 1 page")).toBeTruthy();
    fireEvent.click(shelf("Lights and signals, 34 pages"));
    expect(opened).toEqual([["b", undefined]]);
  });

  it("gets thicker as a notebook gets longer", async () => {
    await show([
      book("a", "Thin", { pages: 0 }),
      book("b", "Some", { pages: 10 }),
      book("c", "More", { pages: 30 }),
      book("d", "Fat", { pages: 80 }),
    ]);
    const thick = ["Thin, No pages", "Some, 10 pages", "More, 30 pages", "Fat, 80 pages"].map(
      (name) => shelf(name).querySelector(".book")?.getAttribute("data-thick"),
    );
    expect(thick).toEqual(["2", "3", "4", "5"]);
  });

  it("shows titles in any script", async () => {
    await show([book("a", "Gelgit çizelgesi İzmir"), book("b", "港の潮汐ノート")]);
    expect(shelf("Gelgit çizelgesi İzmir, No pages")).toBeTruthy();
    expect(shelf("港の潮汐ノート, No pages")).toBeTruthy();
  });

  it("is one stop for Tab, and the arrow keys move among the books", async () => {
    rows(2);
    await show();
    const [a, b, c] = [
      shelf("Harbour tides, 14 pages"),
      shelf("Lights and signals, 34 pages"),
      shelf("Night watch, 1 page"),
    ];
    expect([a, b, c].map((el) => el.tabIndex)).toEqual([0, -1, -1]);
    a.focus();
    key("ArrowRight");
    expect(document.activeElement).toBe(b);
    // The row below has one book, which is the nearest one.
    key("ArrowDown");
    expect(document.activeElement).toBe(c);
    key("ArrowUp");
    expect(document.activeElement).toBe(a);
    key("End");
    expect(document.activeElement).toBe(c);
    expect([a, c].map((el) => el.tabIndex)).toEqual([-1, 0]);
    key("Home");
    expect(document.activeElement).toBe(a);
  });

  it("remembers the list once it is chosen", async () => {
    const first = await show();
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(shelf("Harbour tides, 14 pages, Today")).toBeTruthy();
    first.view.unmount();
    await show();
    expect(screen.getByRole("radio", { name: "List" }).getAttribute("aria-checked")).toBe("true");
    expect(shelf("Harbour tides, 14 pages, Today")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Covers" }));
    expect(shelf("Harbour tides, 14 pages")).toBeTruthy();
  });

  it("offers the same choices from the More button and a right click", async () => {
    await show();
    fireEvent.click(shelf("More for Night watch"));
    const menu = await screen.findByRole("menu", { name: "Notebook: Night watch" });
    const names = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.querySelector(".ui-menu-label")?.textContent);
    expect(names).toEqual([
      "Open",
      "Add to conversation",
      "Pin to front",
      "Edit title and cover",
      "Hide from AI",
      "Move to another project…",
      "Copy to another project…",
      "Export pages…",
      "Archive",
      "Delete notebook",
    ]);
    closeMenu();
    fireEvent.contextMenu(shelf("Harbour tides, 14 pages"));
    expect(await screen.findByRole("menu", { name: "Notebook: Harbour tides" })).toBeTruthy();
  });
});

describe("closing", () => {
  it("can be hidden where there is something behind it, even with no notebooks", async () => {
    const close = vi.fn();
    await show([], [], close);
    fireEvent.click(screen.getByRole("button", { name: "Hide notebook" }));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("offers no way to close where there is nothing behind it", async () => {
    await show();
    expect(screen.queryByRole("button", { name: "Hide notebook" })).toBeNull();
  });
});

describe("deleting a notebook", () => {
  const confirm = async () =>
    fireEvent.click(await screen.findByRole("button", { name: "Delete notebook" }));

  it("asks first when it has pages, and changes nothing when it is kept", async () => {
    const { side } = await show();
    shelf("Lights and signals, 34 pages").focus();
    key("Delete");
    const dialog = await screen.findByRole("dialog", { name: "Delete this notebook?" });
    expect(dialog.textContent).toContain("“Lights and signals” will be deleted with its 34 pages");
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(side.called("notebook_delete")).toEqual([]);
    expect(document.activeElement).toBe(shelf("Lights and signals, 34 pages"));
  });

  it("asks nothing about an empty one", async () => {
    const { side } = await show([book("a", "Empty"), book("b", "Other")]);
    shelf("Empty, No pages").focus();
    key("Delete");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(side.called("notebook_delete")).toHaveLength(1));
  });

  it("brings back all that was deleted in a row", async () => {
    const { side } = await show([book("a", "One"), book("b", "Two"), book("c", "Three")]);
    shelf("One, No pages").focus();
    key("Delete");
    await screen.findByText("Deleted “One”");
    await waitFor(() => expect(document.activeElement).toBe(shelf("Two, No pages")));
    key("Delete");
    await screen.findByText("Deleted 2 notebooks");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(shelf("One, No pages")).toBeTruthy());
    expect(shelf("Two, No pages")).toBeTruthy();
    expect(side.called("notebook_restore").map((a) => a.id)).toEqual(["b", "a"]);
  });

  it("offers Undo, and keeps the keyboard on the next book", async () => {
    const { side } = await show();
    shelf("Lights and signals, 34 pages").focus();
    key("Delete");
    await confirm();
    await waitFor(() => expect(screen.queryByRole("button", { name: /Lights/ })).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(shelf("Night watch, 1 page")));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(shelf("Lights and signals, 34 pages")).toBeTruthy());
    expect(side.called("notebook_restore")).toEqual([{ workspaceId: "w1", id: "b" }]);
  });

  it("takes one book for one press, however long the key is held", async () => {
    const { side } = await show();
    shelf("Harbour tides, 14 pages").focus();
    key("Delete", { repeat: true });
    expect(side.called("notebook_delete")).toEqual([]);
  });

  it("goes to the invitation when the last one is deleted", async () => {
    await show([book("a", "Only one")]);
    shelf("Only one, No pages").focus();
    key("Delete");
    await screen.findByText("Make your first notebook");
    await waitFor(() => expect(document.activeElement).toBe(shelf("New notebook")));
  });

  it("says so when it cannot", async () => {
    const { side } = await show();
    side.failing.add("notebook_delete");
    shelf("Harbour tides, 14 pages").focus();
    key("Delete");
    await confirm();
    expect(await screen.findByText("The disk is full.")).toBeTruthy();
    expect(shelf("Harbour tides, 14 pages")).toBeTruthy();
  });
});

describe("making and changing a notebook", () => {
  const title = () => screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement;

  it("starts from the invitation with a cover chosen, and opens the new notebook", async () => {
    const { side, opened } = await show([]);
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Search all pages" })).toBeNull();
    fireEvent.click(shelf("New notebook"));
    const create = screen.getByRole("button", { name: "Create notebook" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect((screen.getByRole("radio", { name: "Blue" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("radio", { name: "Wave" }) as HTMLInputElement).checked).toBe(true);
    type(title(), "  Harbour tides  ");
    fireEvent.click(screen.getByRole("radio", { name: "Rose" }));
    fireEvent.click(screen.getByRole("radio", { name: "Compass" }));
    const preview = document.querySelector(".nb-form-book .book") as HTMLElement;
    expect([preview.dataset.color, preview.textContent]).toEqual(["rose", "  Harbour tides  "]);
    fireEvent.click(create);
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(side.called("notebook_create")).toEqual([
      {
        workspaceId: "w1",
        title: "Harbour tides",
        color: "rose",
        symbol: "compass",
        texture: "cloth",
      },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("puts paper or a picture on the cover, and goes back to the symbol", async () => {
    vi.mocked(smallPicture).mockResolvedValue("data:image/webp;base64,AAAA");
    const { side, opened } = await show([]);
    fireEvent.click(shelf("New notebook"));
    type(title(), "Harbour tides");
    const preview = () => document.querySelector(".nb-form-book .book") as HTMLElement;
    fireEvent.click(screen.getByRole("radio", { name: "Paper" }));
    expect(preview().dataset.texture).toBe("paper");
    const chosen = new File(["x"], "sea.png", { type: "image/png" });
    const picker = document.querySelector("input[type=file]") as HTMLInputElement;
    fireEvent.change(picker, { target: { files: [chosen] } });
    await screen.findByRole("button", { name: "Remove picture" });
    expect(preview().querySelector("img")?.getAttribute("src")).toMatch(/^data:image/);
    fireEvent.click(screen.getByRole("button", { name: "Remove picture" }));
    expect(preview().querySelector("img")).toBeNull();
    fireEvent.change(picker, { target: { files: [chosen] } });
    await screen.findByRole("button", { name: "Remove picture" });
    fireEvent.click(screen.getByRole("button", { name: "Create notebook" }));
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(side.called("notebook_create")[0]).toMatchObject({ texture: "paper" });
    expect(side.called("notebook_set_picture")[0]).toMatchObject({ data: "AAAA" });
  });

  it("says when a file is no picture, and keeps the cover", async () => {
    vi.mocked(smallPicture).mockRejectedValue(new Error("no"));
    await show([]);
    fireEvent.click(shelf("New notebook"));
    const picker = document.querySelector("input[type=file]") as HTMLInputElement;
    fireEvent.change(picker, { target: { files: [new File(["x"], "notes.txt")] } });
    expect((await screen.findByRole("alert")).textContent).toMatch(/can't show this file/);
    expect(document.querySelector(".nb-form-book img")).toBeNull();
  });

  it("suggests a colour and a symbol that no other book has", async () => {
    await show();
    fireEvent.click(shelf("New notebook"));
    expect((screen.getByRole("radio", { name: "Teal" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("radio", { name: "Leaf" }) as HTMLInputElement).checked).toBe(true);
  });

  it("renames with F2", async () => {
    const { side } = await show();
    shelf("Harbour tides, 14 pages").focus();
    key("F2");
    expect(screen.getByRole("heading", { name: "Edit notebook" })).toBeTruthy();
    expect(title().value).toBe("Harbour tides");
    type(title(), "Tide log");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(shelf("Tide log, 14 pages")).toBeTruthy());
    expect(side.called("notebook_update")).toEqual([
      {
        workspaceId: "w1",
        id: "a",
        title: "Tide log",
        color: "blue",
        symbol: "wave",
        texture: "cloth",
      },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps what was typed when saving fails", async () => {
    const { side } = await show();
    side.failing.add("notebook_update");
    shelf("Harbour tides, 14 pages").focus();
    key("F2");
    type(title(), "Tide log");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("The disk is full.")).toBeTruthy();
    expect(title().value).toBe("Tide log");
  });
});

describe("searching all pages", () => {
  const field = () => screen.getByRole("textbox", { name: "Search all pages" });
  const notes = () => [
    page("How a prediction is made", "Waves.\nThe **sill** holds water back.", {
      id: "n1",
      notebookId: "a",
    }),
    page("Colour at night", "Red keeps night vision.", { id: "n2", notebookId: "b" }),
  ];

  it("shows the page, its matching line and its notebook, and opens it", async () => {
    const { side, opened } = await show(HARBOUR(), notes());
    type(field(), "sill");
    const hit = await screen.findByRole("button", { name: /How a prediction is made/ });
    expect(hit.textContent).toContain("The sill holds water back.");
    expect(hit.querySelector("mark")?.textContent).toBe("sill");
    expect(hit.textContent).toContain("Harbour tides");
    expect(screen.queryByRole("button", { name: /Night watch/ })).toBeNull();
    expect(side.called("note_search")).toEqual([
      { workspaceId: "w1", notebookId: null, query: "sill" },
    ]);
    fireEvent.click(hit);
    expect(opened).toEqual([["a", "n1"]]);
  });

  it("says when nothing is found, and Escape brings the books back", async () => {
    await show(HARBOUR(), notes());
    type(field(), "lighthouse");
    expect(await screen.findByText(/Nothing found for “lighthouse”/)).toBeTruthy();
    fireEvent.keyDown(field(), { key: "Escape" });
    expect((field() as HTMLInputElement).value).toBe("");
    expect(shelf("Harbour tides, 14 pages")).toBeTruthy();
  });

  it("moves from the field into the results with the arrow keys and back", async () => {
    await show(HARBOUR(), notes());
    type(field(), "night");
    const hit = await screen.findByRole("button", { name: /Colour at night/ });
    field().focus();
    key("ArrowDown");
    expect(document.activeElement).toBe(hit);
    key("ArrowUp");
    expect(document.activeElement).toBe(field());
  });

  it("says so when the search fails", async () => {
    const { side } = await show(HARBOUR(), notes());
    side.failing.add("note_search");
    type(field(), "sill");
    expect((await screen.findByRole("alert")).textContent).toContain("The disk is full.");
  });
});
