// @vitest-environment jsdom
/** What is asked of the native side, and what happens when things change while it answers. */
import { render, screen, waitFor } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notebook, page, prepareDom, project, source } from "./test-backend";

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { open as chooseFolder } from "@tauri-apps/plugin-dialog";
import { session, setSession, setWorkspace } from "../../lib/app-state";
import type { Note, Notebook } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { dismissToast, ToastHost } from "../../ui";
import {
  allTags,
  cardOf,
  cards,
  cardsProject,
  clearCards,
  hasTag,
  isTemplate,
  loadCards,
  setShownTag,
  shownTag,
} from "./cards";
import {
  addPage,
  arrange,
  dayFrom,
  dayKey,
  duplicatePage,
  filled,
  importFolder,
  linkMention,
  mentionsOf,
  newPage,
  openToday,
  placePage,
  plainPages,
  setProp,
  setTemplate,
  templatePages,
  titleOf,
} from "./linked";
import { clearPages, editPage, loadNotebooks, loadPages, notebooks, pages } from "./pages";
import { backend } from "./test-backend";

prepareDom();

let serial = 0;
/** Unsaved text is remembered for the whole session, so every test has pages of its own. */
const fresh = () => {
  serial += 1;
  return (name: string) => `${name}${serial}`;
};
const start = async (books: Notebook[], notes: Note[], open: string | null = null) => {
  const native = backend(books, notes);
  vi.mocked(call).mockImplementation(native.call as unknown as typeof call);
  setWorkspace(project("w1"));
  setSession({ openNotebookId: open, openNoteId: null });
  await loadNotebooks("w1");
  if (open) await loadPages("w1", open);
  await loadCards("w1");
  render(() => <ToastHost />);
  return native;
};
const book = (id: string) => notebooks.find((b) => b.id === id) as Notebook;
const note = (id: string) => pages.find((p) => p.id === id) as Note;
const order = () => pages.map((p) => p.id);

beforeEach(() => {
  for (let i = 0; i < 4; i += 1) dismissToast();
  clearPages();
  clearCards();
});

describe("the cards of a project", () => {
  it("do not come from a project that was left while they were read", async () => {
    const id = fresh();
    const native = await start(
      [notebook("b1"), notebook("b2", "w2")],
      [page(id("a"), "one"), page(id("z"), "two", { workspaceId: "w2", notebookId: "b2" })],
    );
    setShownTag("sea");
    const go = native.hold("note_cards", "after");
    const late = loadCards("w1");
    setWorkspace(project("w2"));
    go();
    await late;
    expect(cardsProject()).toBe("w1");
    await loadCards("w2");
    expect(cards.map((c) => c.id)).toEqual([id("z")]);
    expect(shownTag()).toBeNull();
    // Nothing is asked for a project that is not open.
    const before = native.called("note_cards").length;
    await loadCards("w1");
    expect(native.called("note_cards")).toHaveLength(before);
  });

  it("are there when a load ends that a later one replaced", async () => {
    const id = fresh();
    const native = await start([notebook("b1")], [page(id("a"), "one")]);
    clearCards();
    const go = native.hold("note_cards", "after");
    const first = loadCards("w1");
    native.notes.push(page(id("b"), "two"));
    const second = loadCards("w1");
    go();
    await first;
    expect(cardOf(id("b"))).toBeTruthy();
    await second;
  });

  it("keep a value that was set while an older list was on its way", async () => {
    const id = fresh();
    const native = await start([notebook("b1")], [page(id("a"), "one")]);
    const go = native.hold("note_cards", "after");
    const late = loadCards("w1");
    await setProp({ id: id("a") }, "status01", "done0001");
    const asked = native.called("note_cards").length;
    go();
    await late;
    expect(cardOf(id("a"))?.props).toEqual({ status01: "done0001" });
    await waitFor(() => expect(native.called("note_cards").length).toBeGreaterThan(asked));
    expect(cardOf(id("a"))?.props).toEqual({ status01: "done0001" });
  });

  it("count tags whatever their case, and find those below a tag", async () => {
    const id = fresh();
    await start(
      [notebook("b1")],
      [page(id("a"), "#Sea #sea/harbour"), page(id("b"), "#sea"), page(id("c"), "#seaside")],
    );
    expect(allTags()[0]).toEqual({ name: "Sea", count: 2 });
    const has = cards.filter((c) => hasTag(c, "SEA")).map((c) => c.id);
    expect(has).toEqual([id("a"), id("b")]);
  });
});

describe("the values of a page", () => {
  it("come back alone when one cannot be saved, and can be taken away", async () => {
    const id = fresh();
    const native = await start([notebook("b1")], [page(id("a"), "one")]);
    const card = { id: id("a") };
    await setProp(card, "status01", "todo0001");
    native.failing.add("note_set_prop");
    const failed = setProp(card, "status01", "done0001");
    expect(cardOf(card.id)?.props.status01).toBe("done0001");
    await failed;
    expect(cardOf(card.id)?.props).toEqual({ status01: "todo0001" });
    expect(await screen.findByText("The disk is full.")).toBeTruthy();
    native.failing.clear();
    await setProp(card, "due00001", "2026-12-26");
    await setProp(card, "status01", null);
    expect(cardOf(card.id)?.props).toEqual({ due00001: "2026-12-26" });
  });

  it("are saved one after the other, so that the last one stays", async () => {
    const id = fresh();
    const native = await start([notebook("b1")], [page(id("a"), "one")]);
    const go = native.hold("note_set_prop");
    const both = [1, 2].map((n) => setProp({ id: id("a") }, "count001", n));
    await Promise.resolve();
    expect(native.called("note_set_prop")).toHaveLength(1);
    go();
    await Promise.all(both);
    expect(native.called("note_set_prop").map((a) => a.value)).toEqual([1, 2]);
    expect(cardOf(id("a"))?.props.count001).toBe(2);
  });

  it("an arrangement keeps what is not changed", async () => {
    const id = fresh();
    const native = await start([notebook(id("b"))], []);
    await arrange(book(id("b")), { view: "board" });
    await arrange(book(id("b")), { sort: "title" });
    expect(native.called("notebook_set_arrangement").at(-1)?.arrangement).toEqual({
      ...{ view: "board", sort: "title" },
    });
  });
});

describe("templates", () => {
  const withTemplate = async () => {
    const id = fresh();
    const b = id("b");
    const body = "## {{date:YYYY}}\n\n- [ ] Read {{title}}.[^aaaaaa]";
    const native = await start(
      [notebook(b)],
      [
        page(id("one"), "1", { notebookId: b }),
        page(id("form"), body, { notebookId: b, sources: [source("aaaaaa"), source("bbbbbb")] }),
        page(id("two"), "2", { notebookId: b }),
      ],
      b,
    );
    await setProp({ id: id("form") }, "status01", "todo0001");
    await setTemplate(note(id("form")), true);
    return { id, native, b };
  };

  it("give a new page their text, sources and values", async () => {
    const { id, native, b } = await withTemplate();
    const made = await newPage(book(b), cardOf(id("form")), "The gauge");
    const { body, sources } = native.note(made.id);
    expect(body).toBe(`## ${new Date().getFullYear()}\n\n- [ ] Read The gauge.[^aaaaaa]`);
    expect(sources.map((s) => s.id)).toEqual(["aaaaaa"]);
    await waitFor(() => expect(cardOf(made.id)?.props).toEqual({ status01: "todo0001" }));
    expect(isTemplate(made.id)).toBe(false);
  });

  it("say so when they are gone, and make nothing", async () => {
    const { id, native, b } = await withTemplate();
    const card = { ...cardOf(id("form")) } as NonNullable<ReturnType<typeof cardOf>>;
    await native.call("note_delete", { id: id("form") });
    expect(await addPage(b, card)).toBe(false);
    expect(native.called("note_create")).toHaveLength(0);
    expect(await screen.findByText(/not in this notebook any more/)).toBeTruthy();
  });

  it("lie apart in the list, and a page still goes where it was put", async () => {
    const { id } = await withTemplate();
    expect(plainPages().map((p) => p.id)).toEqual([id("one"), id("two")]);
    expect(templatePages().map((p) => p.id)).toEqual([id("form")]);
    await placePage(note(id("one")), 1);
    expect(plainPages().map((p) => p.id)).toEqual([id("two"), id("one")]);
    await placePage(note(id("one")), 0);
    expect(plainPages().map((p) => p.id)).toEqual([id("one"), id("two")]);
    // The only template has nowhere to go.
    const before = order();
    await placePage(note(id("form")), 0);
    expect(order()).toEqual(before);
  });

  it("stay templates when they are copied, right below", async () => {
    const { id, native } = await withTemplate();
    await duplicatePage(note(id("form")));
    const copy = native.notes.find((n) => n.title === `${id("form")} (copy)`) as Note;
    expect(isTemplate(copy.id)).toBe(true);
    expect(order().indexOf(copy.id)).toBe(order().indexOf(id("form")) + 1);
    expect(session.openNoteId).toBe(copy.id);
    await waitFor(() => expect(cardOf(copy.id)?.props).toEqual({ status01: "todo0001" }));
  });

  it("fill in the day and the time", () => {
    const now = new Date(2026, 11, 6, 7, 5);
    expect(filled("{{date:DD.MM.YYYY}} {{ time }} {{title}} {{other}}", "T", now)).toBe(
      "06.12.2026 07:05 T {{other}}",
    );
    expect(dayKey(now)).toBe("2026-12-06");
    expect(dayFrom("2026-12-06")?.getDate()).toBe(6);
    expect(dayFrom("2026-02-31")).toBeNull();
    expect(dayFrom("soon")).toBeNull();
  });
});

describe("a copy of a page", () => {
  it("has what was typed a moment ago, and does not pull the person back", async () => {
    const id = fresh();
    const b = id("b");
    const native = await start([notebook(b)], [page(id("a"), "old", { notebookId: b })], b);
    editPage(note(id("a")), { body: "new" });
    const go = native.hold("note_create");
    const copying = duplicatePage(note(id("a")));
    setSession({ openNoteId: "elsewhere" });
    go();
    await copying;
    expect(native.notes.at(-1)?.body).toBe("new");
    expect(session.openNoteId).toBe("elsewhere");
  });

  it("keeps a very long title within the limit", async () => {
    const id = fresh();
    const b = id("b");
    const long = "t".repeat(500);
    const native = await start(
      [notebook(b)],
      [page(id("a"), "", { notebookId: b, title: long })],
      b,
    );
    await duplicatePage(note(id("a")));
    const { title } = native.notes.at(-1) as Note;
    expect(title).toHaveLength(500);
    expect(title.endsWith(" (copy)")).toBe(true);
  });
});

describe("today's page", () => {
  it("is made once, from the template, also when no notebook was open yet", async () => {
    const id = fresh();
    const daily = { ...notebook(id("days")), daily: true };
    const native = await start([daily], [page(id("form"), "{{title}}", { notebookId: daily.id })]);
    await native.call("note_set_template", { id: id("form"), template: true });
    // As after a start, before the notebook was ever on screen.
    clearCards();
    expect(await openToday()).toBe(true);
    const made = native.note(session.openNoteId);
    expect(made.body).toBe(made.title);
    expect(session.openNotebookId).toBe(daily.id);
    expect(await openToday()).toBe(true);
    expect(session.openNoteId).toBe(made.id);
    expect(native.notes).toHaveLength(2);
  });

  it("is in the list of a notebook that is open without it", async () => {
    const id = fresh();
    const daily = { ...notebook(id("days")), daily: true };
    // Empty, so nothing in the list tells whose pages they are.
    await start([daily], [], daily.id);
    await openToday();
    expect(pages.map((p) => p.id)).toEqual([session.openNoteId]);
  });

  it("does not open in a project it is not from", async () => {
    const native = await start([notebook("b1"), notebook("b2", "w2")], []);
    const go = native.hold("note_daily", "after");
    const opening = openToday();
    await waitFor(() => expect(native.called("note_daily")).toHaveLength(1));
    setWorkspace(project("w2"));
    setSession({ openNotebookId: null, openNoteId: null });
    go();
    expect(await opening).toBe(false);
    expect(session.openNoteId).toBeNull();
  });
});

describe("a link made from words", () => {
  const two = async () => {
    const id = fresh();
    const b = id("b");
    const title = id("Tides");
    const native = await start(
      [notebook(b)],
      [
        page(id("to"), "", { notebookId: b, title }),
        page(id("from"), `See ${title}.`, { notebookId: b }),
      ],
      b,
    );
    return { id, native, title };
  };

  it("takes the place of the words", async () => {
    const { id, native, title } = await two();
    const [mention] = await mentionsOf(note(id("to")));
    if (!mention) throw new Error("not mentioned");
    expect(mention.linked).toBe(false);
    expect(await linkMention(mention, note(id("to")))).toBe(true);
    expect(native.note(id("from")).body).toBe(`See [${title}](nagi:note/${id("to")}).`);
    expect((await mentionsOf(note(id("to"))))[0]?.linked).toBe(true);
    expect(titleOf(id("to"))).toBe(title);
  });

  it("is not made where the page has changed, not even if that is not saved", async () => {
    const { id, native } = await two();
    const [mention] = await mentionsOf(note(id("to")));
    if (!mention) throw new Error("not mentioned");
    editPage(note(id("from")), { body: "Something else." });
    expect(await linkMention(mention, note(id("to")))).toBe(false);
    expect(native.note(id("from")).body).toBe("Something else.");
    expect(await screen.findByText("That page has changed meanwhile. Look again.")).toBeTruthy();
  });

  it("says when it could not be saved", async () => {
    const { id, native } = await two();
    const [mention] = await mentionsOf(note(id("to")));
    if (!mention) throw new Error("not mentioned");
    native.refusing.set("note_update", new AppError("invalid", "The page is too long"));
    expect(await linkMention(mention, note(id("to")))).toBe(false);
    expect(
      await screen.findByText("The link is not saved yet. The page is too long."),
    ).toBeTruthy();
  });
});

describe("a folder of Markdown", () => {
  it("opens when it became one notebook, unless the person went on", async () => {
    const id = fresh();
    const native = await start([notebook(id("vault"))], []);
    vi.mocked(chooseFolder).mockResolvedValue("C:\\vault");
    const answer = {
      ...{ pages: 2, notebooks: 1, links: 1, files: 1, leftOut: [], notebookId: id("vault") },
    };
    const real = native.call;
    vi.mocked(call).mockImplementation((async (command: string, args: Record<string, unknown>) =>
      command === "note_import" ? answer : real(command, args)) as unknown as typeof call);
    await importFolder("w1");
    expect(session.openNotebookId).toBe(id("vault"));
    expect(
      await screen.findByText(
        "2 pages in 1 notebook with 1 link. 1 picture or file stayed in the folder.",
      ),
    ).toBeTruthy();
    setSession({ openNotebookId: null });
    const importing = importFolder("w1");
    setSession({ openNotebookId: "elsewhere" });
    await importing;
    expect(session.openNotebookId).toBe("elsewhere");
  });

  it("says why it was not brought in, in place of the message before", async () => {
    const native = await start([], []);
    vi.mocked(chooseFolder).mockResolvedValue("C:\\empty");
    native.refusing.set("note_import", new AppError("not_found", "There are no Markdown files."));
    await importFolder("w1");
    expect(await screen.findByText("There are no Markdown files.")).toBeTruthy();
    dismissToast();
    await waitFor(() => expect(screen.queryByText("Bringing the pages in…")).toBeNull());
  });
});
