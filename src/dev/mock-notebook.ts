/** MOCK NOTEBOOKS. Made-up pages for `pnpm dev:ui`. Development only. */
import type { Note, Notebook, PageSource } from "../lib/contracts";
import { type Handlers, HOUR, id, missing, now, start } from "./mock-tools";

const HARMONICS = "https://ocean.example.org/tides/harmonics";

const source = (key: string, title: string, url: string, excerpt: string): PageSource => ({
  id: key,
  title,
  url,
  excerpt,
  capturedAt: now - 30 * HOUR,
});

export function notebookHandlers(workspaces: string[]): Handlers {
  const [tide, lantern] = workspaces;
  const empty = start.get("notebooks") === "none";
  const book = (
    workspaceId: string,
    title: string,
    color: Notebook["color"],
    symbol: Notebook["symbol"],
    ago: number,
  ) => ({
    id: id("notebook"),
    workspaceId,
    title,
    color,
    symbol,
    texture: "cloth" as Notebook["texture"],
    picture: null as string | null,
    favorite: ago === 3,
    createdAt: now - (ago + 200) * HOUR,
    updatedAt: now - ago * HOUR,
    deleted: false,
  });
  const books =
    tide && lantern && !empty
      ? [
          book(tide, "Learning tides", "blue", "wave", 3),
          book(tide, "Harbour lights and how people read them at night", "amber", "lamp", 26),
          book(tide, "Field trips", "green", "compass", 90),
          book(tide, "Chart typography", "rose", "pencil", 160),
          book(lantern, "Dimmer notes", "slate", "gear", 31),
        ]
      : [];
  const page = (
    notebook: number,
    title: string,
    body: string,
    sources: PageSource[],
    position: number,
    ago: number,
  ) => ({
    id: id("note"),
    workspaceId: books[notebook]?.workspaceId ?? "",
    notebookId: books[notebook]?.id ?? "",
    title,
    body,
    sources,
    position,
    createdAt: now - (ago + 5) * HOUR,
    updatedAt: now - ago * HOUR,
    deleted: false,
  });
  const notes = books.length
    ? [
        page(
          0,
          "How a prediction is made",
          `A tide is a sum of simple waves, and each harbour gives them its own heights and delays.[^harm01a]\n\n> Two dozen waves are enough for most ports.[^harm02b]\n\n## What that means for the table\n\n- Work in minutes, not hours\n- Keep the station's own epoch\n- Never add the weather\n\nThe chart should say that wind and pressure are left out. A deep low can lift the water by half a metre, which is more than our rounding error will ever be.\n\n## Still open\n\nDo we round high water to the nearest minute, or down?`,
          [
            source(
              "harm01a",
              "Harmonic constituents",
              HARMONICS,
              "The sea at any harbour rises and falls as a sum of simple waves. Each harbour gives those waves its own heights and delays.",
            ),
            source(
              "harm02b",
              "Harmonic constituents",
              HARMONICS,
              "Two dozen waves are enough for most ports.",
            ),
          ],
          0,
          3,
        ),
        page(0, "Stations to test with", "One mixed, one diurnal, one with a gap.", [], 1, 22),
        page(0, "Rounding high water", "Round to the nearest minute, not down.", [], 2, 30),
        page(
          1,
          "Colour at night",
          "Red keeps night vision. White does not.\n\n> A white light seen for one second costs the eye twenty minutes.\n\n## On the water\n\nGreen reads as land from far away, and amber reads as a road. Only the rhythm says which light it is.\n\n- Count the dark, not the flashes\n- Say the period out loud",
          [],
          0,
          26,
        ),
        page(
          2,
          "What to bring",
          "## Always\n\n- [x] Boots and the tide table\n- [ ] Spare battery\n- [ ] A pencil, because pens stop in the cold\n\n## For the estuary\n\nLeave two hours before low water. The way back is shorter than it looks and wetter than it was.",
          [],
          0,
          90,
        ),
        page(4, "Dimmer curve", "Linear looks wrong below 20%.", [], 0, 31),
      ]
    : [];

  const pictures = new Map<string, string>();

  type Book = (typeof books)[number];
  type Page = (typeof notes)[number];
  const live = <T extends { deleted: boolean }>(all: T[]) => all.filter((x) => !x.deleted);
  const theBook = (wanted: string): Book => books.find((b) => b.id === wanted) ?? missing();
  const thePage = (wanted: string): Page => notes.find((n) => n.id === wanted) ?? missing();
  const shownBook = ({ deleted: _, ...b }: Book): Notebook => ({
    ...b,
    pages: live(notes).filter((n) => n.notebookId === b.id).length,
  });
  const shownPage = ({ deleted: _, ...n }: Page): Note => n;
  const inBook = (notebookId: string) =>
    live(notes)
      .filter((n) => n.notebookId === notebookId)
      .sort((a, b) => a.position - b.position);
  const renumber = (notebookId: string) =>
    inBook(notebookId).forEach((n, position) => {
      n.position = position;
    });
  const list = (workspaceId: string, notebookId: string | null) =>
    notebookId
      ? inBook(notebookId)
      : live(notes)
          .filter((n) => n.workspaceId === workspaceId && !theBook(n.notebookId).deleted)
          .sort((a, b) => b.updatedAt - a.updatedAt);

  return {
    notebook_list: ({ workspaceId }) =>
      live(books)
        .filter((b) => b.workspaceId === workspaceId)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(shownBook),
    notebook_create: ({ workspaceId, title, color, symbol, texture }) => {
      const added = { ...book(workspaceId, title, color, symbol, 0), texture };
      books.push(added);
      return shownBook(added);
    },
    notebook_update: ({ id, title, color, symbol, texture }) =>
      shownBook(
        Object.assign(theBook(id), { title, color, symbol, texture, updatedAt: Date.now() }),
      ),
    notebook_set_picture: ({ id: wanted, data }) => {
      const picture = data && id("picture");
      if (picture) pictures.set(picture, `data:image/webp;base64,${data}`);
      return shownBook(Object.assign(theBook(wanted), { picture }));
    },
    notebook_picture: ({ id }) => pictures.get(theBook(id).picture ?? "") ?? null,
    notebook_delete: ({ id }) => {
      theBook(id).deleted = true;
      return null;
    },
    notebook_restore: ({ id }) => shownBook(Object.assign(theBook(id), { deleted: false })),
    notebook_set_favorite: ({ id, favorite }) => {
      theBook(id).favorite = favorite;
      return null;
    },
    notebook_previews: ({ workspaceId }) =>
      live(books)
        .filter((b) => b.workspaceId === workspaceId)
        .flatMap((b) => {
          const [last] = inBook(b.id)
            .filter((n) => n.title || n.body)
            .sort((x, y) => y.updatedAt - x.updatedAt);
          const text = last?.body.slice(0, 600) ?? "";
          return last ? [{ notebookId: b.id, noteId: last.id, title: last.title, text }] : [];
        }),
    note_list: ({ workspaceId, notebookId }) => list(workspaceId, notebookId).map(shownPage),
    note_search: ({ workspaceId, notebookId, query }) =>
      list(workspaceId, notebookId)
        .filter((n) => `${n.title}\n${n.body}`.toLowerCase().includes(query.toLowerCase()))
        .map(shownPage),
    note_create: ({ workspaceId, notebookId, title, body, sources }) => {
      let target = notebookId ? theBook(notebookId) : undefined;
      target ??= live(books).find((b) => b.workspaceId === workspaceId);
      if (!target) {
        target = book(workspaceId, "Notes", "sand", "book", 0);
        books.push(target);
      }
      const added = {
        ...page(0, title, body, sources, inBook(target.id).length, 0),
        workspaceId,
        notebookId: target.id,
      };
      notes.push(added);
      target.updatedAt = Date.now();
      return shownPage(added);
    },
    note_update: ({ id, title, body, addSources }) => {
      const n = thePage(id);
      Object.assign(n, { title, body, updatedAt: Date.now() });
      n.sources = [...n.sources, ...addSources];
      return shownPage(n);
    },
    note_remove_source: ({ id, sourceId }) => {
      const n = thePage(id);
      n.sources = n.sources.filter((s) => s.id !== sourceId);
      return shownPage(n);
    },
    note_move: ({ id, notebookId, position }) => {
      const n = thePage(id);
      const from = n.notebookId;
      const others = inBook(notebookId).filter((x) => x.id !== id);
      others.splice(position ?? others.length, 0, n);
      n.notebookId = notebookId;
      others.forEach((x, i) => {
        x.position = i;
      });
      if (from !== notebookId) renumber(from);
      return shownPage(n);
    },
    note_delete: ({ id }) => {
      const n = thePage(id);
      n.deleted = true;
      renumber(n.notebookId);
      return null;
    },
    note_restore: ({ id }) => {
      const n = Object.assign(thePage(id), { deleted: false });
      renumber(n.notebookId);
      return shownPage(n);
    },
    note_export: ({ workspaceId, notebookId }) => list(workspaceId, notebookId).length,
  };
}
