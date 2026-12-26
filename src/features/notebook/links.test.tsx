// @vitest-environment jsdom
/** The end of a page, the list with templates, and the menus that make pages. */
import { fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { notebook, page, prepareDom } from "./test-backend";

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { session, setSession } from "../../lib/app-state";
import { ALL_PAGES } from "./linked";
import { doc, editor, ids, pageMenu, showPane, type } from "./test-pane";

prepareDom();

const nav = () => screen.getByRole("navigation", { name: "Pages" });
const list = (name: string) => within(nav()).queryByRole("list", { name });
const rows = (name: string) =>
  [...(list(name)?.querySelectorAll("button") ?? [])].map((b) => b.textContent);
const links = () => screen.queryByRole("region", { name: "Links to this page" });
const go = (id: string) => setSession({ openNoteId: id });

/** A page with a title of its own, one that links to it, one that only names it, and one more. */
const start = async () => {
  const { b, c, p, q, r } = ids();
  const last = `last-${p}`;
  const pane = showPane(
    [notebook(b), notebook(c, "w1", "Trips")],
    [
      page(p, "one", { notebookId: b, title: "Tide tables" }),
      page(q, `- See **[Tide tables](nagi:note/${p})** first.`, { notebookId: b, title: "Charts" }),
      page(r, "Bring the Tide tables along.", { notebookId: c, title: "Packing" }),
      page(last, "nothing", { notebookId: b, title: "Last" }),
    ],
    { book: b, note: p },
  );
  await editor();
  return { ...pane, b, c, p, q, r, last };
};

describe("links to a page", () => {
  it("shows who points to it in plain words, leads there, and is not there without any", async () => {
    const { q, last } = await start();
    await screen.findByRole("heading", { name: "Linked from" });
    const from = within(links() as HTMLElement).getByRole("button", { name: /^Charts/ });
    expect(from.textContent).toContain("See Tide tables first.");
    fireEvent.click(from);
    await waitFor(() => expect(session.openNoteId).toBe(q));
    go(last);
    await waitFor(() => expect(doc()).toBe("nothing"));
    expect(links()).toBeNull();
  });

  it("makes a link of a name that has none", async () => {
    const { native, p, r } = await start();
    const toggle = await screen.findByRole("button", { name: /Mentioned without a link/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Packing")).toBeNull();
    fireEvent.click(toggle);
    // It is in another notebook, which is named.
    expect(screen.getByRole("button", { name: /^Packing/ }).textContent).toContain("Trips");
    const button = screen.getByRole("button", { name: "Link “Tide tables” in Packing" });
    button.focus();
    fireEvent.click(button);
    await waitFor(() =>
      expect(native.note(r).body).toBe(`Bring the [Tide tables](nagi:note/${p}) along.`),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Mentioned without a link/ })).toBeNull(),
    );
    const row = screen.getByRole("button", { name: /^Packing/ });
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it("follows edits of other pages, keeps its rows, and asks nothing while this one is typed", async () => {
    const { native, q, r } = await start();
    await screen.findByRole("heading", { name: "Linked from" });
    const row = within(links() as HTMLElement).getByRole("button", { name: /^Charts/ });
    const asked = native.called("note_mentions").length;
    await type(0, "More. ");
    await waitFor(() => expect(native.called("note_update")).toHaveLength(1));
    const loads = native.called("note_cards").length;
    await waitFor(() => expect(native.called("note_cards").length).toBeGreaterThan(loads));
    expect(native.called("note_mentions")).toHaveLength(asked);
    // Another page changes and is saved.
    Object.assign(native.note(q), { title: "Charts, drawn", updatedAt: 50 });
    Object.assign(native.note(r), { body: "Nothing.", updatedAt: 51 });
    const { loadCards } = await import("./cards");
    await loadCards("w1");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Mentioned without/ })).toBeNull(),
    );
    expect(row.isConnected).toBe(true);
  });

  it("does not show an answer that belongs to the page before", async () => {
    const { native, last } = await start();
    await screen.findByRole("heading", { name: "Linked from" });
    const end = native.hold("note_mentions", "after");
    go(last);
    await waitFor(() => expect(doc()).toBe("nothing"));
    expect(links()).toBeNull();
    end();
    await new Promise((done) => setTimeout(done, 20));
    expect(links()).toBeNull();
  });
});

describe("the list with templates", () => {
  it("has all pages on top, and templates apart, where arrows still reach them", async () => {
    const { native, p, b } = await start();
    await pageMenu("Use as a template");
    await waitFor(() => expect(rows("Templates")).toEqual(["Tide tables"]));
    expect(rows("Pages in order")).toEqual(["Charts", "Last"]);
    const row = (name: string) => within(nav()).getByRole("button", { name });
    // Alt and an arrow go past the template that lies between them.
    row("Last").focus();
    fireEvent.keyDown(row("Last"), { key: "ArrowUp", altKey: true });
    await waitFor(() => expect(rows("Pages in order")).toEqual(["Last", "Charts"]));
    expect(document.activeElement).toBe(row("Last"));
    await waitFor(() => expect(native.called("note_move").at(-1)?.position).toBe(1));
    fireEvent.keyDown(row("Last"), { key: "End" });
    expect(document.activeElement).toBe(row("Tide tables"));
    // A template does not leave its group.
    fireEvent.keyDown(row("Tide tables"), { key: "ArrowUp", altKey: true });
    expect(rows("Templates")).toEqual(["Tide tables"]);
    fireEvent.click(row("All pages"));
    expect([session.openNotebookId, session.openNoteId]).toEqual([b, ALL_PAGES]);
    await waitFor(() => expect(row("All pages").getAttribute("aria-current")).toBe("page"));
    go(p);
    await pageMenu("Stop using as a template");
    await waitFor(() => expect(list("Templates")).toBeNull());
  });

  it("drops a page where the line was, with a template between", async () => {
    const { p } = await start();
    await pageMenu("Use as a template");
    await waitFor(() => expect(rows("Templates")).toHaveLength(1));
    go(p);
    const all = list("Pages in order") as HTMLElement;
    [...all.children].forEach((row, i) => {
      row.getBoundingClientRect = () => new DOMRect(0, i * 30, 100, 30);
    });
    const dataTransfer = { setData: () => {}, setDragImage: () => {}, types: [] };
    const drag = (type: string, at: Element, clientY = 0) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
      Object.assign(event, { dataTransfer });
      at.dispatchEvent(event);
      return event;
    };
    const charts = within(all).getByRole("button", { name: "Charts" });
    drag("dragstart", charts);
    await new Promise((done) => setTimeout(done, 5));
    // It cannot go among the templates.
    expect(drag("dragover", list("Templates") as HTMLElement).defaultPrevented).toBe(false);
    drag("dragover", all, 59);
    drag("drop", all, 59);
    await waitFor(() => expect(rows("Pages in order")).toEqual(["Last", "Charts"]));
  });

  it("makes a page blank or from a template, and puts the keyboard in its title", async () => {
    const { native } = await start();
    const button = () => within(nav()).getByRole("button", { name: "New page" });
    expect(button().getAttribute("aria-haspopup")).toBeNull();
    await pageMenu("Use as a template");
    await waitFor(() => expect(button().getAttribute("aria-haspopup")).toBe("menu"));
    fireEvent.click(button());
    fireEvent.click(await screen.findByRole("menuitem", { name: "Tide tables" }));
    await waitFor(() => expect(doc()).toBe("one"));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Page title" })),
    );
    fireEvent.click(button());
    fireEvent.click(await screen.findByRole("menuitem", { name: "Blank page" }));
    await waitFor(() => expect(doc()).toBe(""));
    expect(native.called("note_create")).toHaveLength(2);
    expect(rows("Templates")).toEqual(["Tide tables"]);
  });

  it("is the same in the menu of a narrow pane", async () => {
    const { last } = await start();
    await pageMenu("Use as a template");
    await waitFor(() => expect(rows("Templates")).toHaveLength(1));
    const open = () => fireEvent.click(screen.getByTitle("Pages in this notebook"));
    open();
    const menu = await screen.findByRole("menu", { name: "Pages" });
    const said = [...menu.querySelectorAll(".ui-menu-label, .ui-menu-heading")];
    expect(said.map((el) => el.textContent)).toEqual([
      ...["All pages", "Charts", "Last", "Templates", "Tide tables", "New page"],
    ]);
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Last" }));
    await waitFor(() => expect(session.openNoteId).toBe(last));
  });

  it("copies a page, and deleting the last page opens its neighbour, not a template", async () => {
    const { native, last, q } = await start();
    await pageMenu("Use as a template");
    await waitFor(() => expect(rows("Templates")).toHaveLength(1));
    go(last);
    await waitFor(() => expect(doc()).toBe("nothing"));
    await pageMenu("Duplicate");
    await waitFor(() => expect(rows("Pages in order")).toEqual(["Charts", "Last", "Last (copy)"]));
    await waitFor(() => expect(session.openNoteId).toBe(native.notes.at(-1)?.id));
    await pageMenu("Delete page");
    await waitFor(() => expect(session.openNoteId).toBe(last));
    await pageMenu("Delete page");
    await waitFor(() => expect(session.openNoteId).toBe(q));
  });
});
