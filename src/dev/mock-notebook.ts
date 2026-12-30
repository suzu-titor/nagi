/** MOCK NOTEBOOKS. Made-up pages for `pnpm dev:ui`. Development only. */

import { PAGE_LINK } from "../features/notebook/cite";
import { tagsIn } from "../features/notebook/tags";
import type { Sticky, Tint } from "../lib/commands/sticky";
import type { Field, Note, Notebook, PageCard, PageSource, Props } from "../lib/contracts";
import { NOTES as STICKY } from "./mock-sticky";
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
  const wantedCount = Number(start.get("notebooks") ?? 0);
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
    pinned: ago === 3,
    archived: false,
    position: null as number | null,
    sources: ago === 3 ? 4 : ago === 26 ? 1 : 0,
    researchCount: ago === 3 || ago === 26 || ago === 160 ? 1 : 0,
    createdAt: now - (ago + 200) * HOUR,
    updatedAt: now - ago * HOUR,
    fields: [] as Field[],
    arrangement: {} as Notebook["arrangement"],
    daily: false,
    /** For the sticky notes, and so not among the others. */
    sticky: false,
    deleted: false,
  });
  const baseBooks =
    tide && lantern && !empty
      ? [
          book(tide, "Learning tides", "blue", "wave", 3),
          book(tide, "Harbour lights and how people read them at night", "amber", "lamp", 26),
          book(tide, "Field trips", "green", "compass", 90),
          book(tide, "Chart typography", "rose", "pencil", 160),
          book(lantern, "Dimmer notes", "slate", "gear", 31),
        ]
      : [];
  const books = [...baseBooks];
  if (tide && wantedCount === 1 && baseBooks.length > 0) {
    // Keep only 1 notebook in tide for testing the 1-notebook direct-entry state.
    const first = baseBooks[0];
    const fifth = baseBooks[4];
    books.splice(0, books.length, ...(first ? [first] : []), ...(lantern && fifth ? [fifth] : []));
  } else if (tide && wantedCount > 4) {
    const colors: Notebook["color"][] = [
      "sand",
      "blue",
      "rose",
      "green",
      "violet",
      "amber",
      "slate",
      "teal",
    ];
    const symbols: Notebook["symbol"][] = [
      "wave",
      "leaf",
      "lamp",
      "compass",
      "flask",
      "book",
      "gear",
      "star",
      "pencil",
      "globe",
    ];
    const topics = [
      "Estuary soundings",
      "Breakwater concrete",
      "Winter storm surges",
      "Navigation buoys",
      "Harbour pilot notes",
      "Spring tide records",
      "Barometer logs",
      "Beacon optics",
      "Mooring chains",
      "Coastal winds",
    ];
    const currentTideCount = books.filter((b) => b.workspaceId === tide).length;
    for (let i = currentTideCount; i < wantedCount; i += 1) {
      const color = colors[i % colors.length] ?? "sand";
      const symbol = symbols[i % symbols.length] ?? "book";
      const extra = book(
        tide,
        `${topics[i % topics.length]} ${Math.floor(i / topics.length) + 1}`,
        color,
        symbol,
        200 + i * 6,
      );
      extra.texture = i % 3 === 0 ? "paper" : "cloth";
      extra.sources = i % 4;
      if (i === 5) extra.pinned = true;
      books.push(extra);
    }
  }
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
    tint: "straw" as Tint,
    pinned: false,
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
        ...(books.length > 2
          ? [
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
          : []),
      ]
    : [];

  /** Links, tags, values, a template and a day, so that every part of the notebook has some. */
  const props = new Map<string, Props>();
  const templates = new Set<string>();
  const days = new Map<string, string>();
  const [tides, lights, trips, type] = books;
  if (tides && lights && trips && type) {
    const [prediction, stations, rounding, night, packing] = notes;
    const link = (to: Page | undefined) => `[${to?.title}](nagi:note/${to?.id})`;
    const option = (key: string, name: string, color: Notebook["color"]) => ({
      id: key,
      name,
      color,
    });
    tides.fields = [
      {
        ...{ id: "status01", name: "Status", kind: "choice" },
        options: [
          option("todo0001", "To do", "slate"),
          option("doing001", "Doing", "amber"),
          option("done0001", "Done", "green"),
        ],
      },
      { id: "due00001", name: "Due", kind: "date", options: [] },
      {
        ...{ id: "area0001", name: "Area", kind: "choices" },
        options: [option("maths001", "Maths", "violet"), option("chart001", "Chart", "teal")],
      },
      { id: "checked1", name: "Checked", kind: "check", options: [] },
    ];
    const add = (
      title: string,
      body: string,
      position: number,
      ago: number,
      values: Props = {},
    ) => {
      const made = page(0, title, body, [], position, ago);
      notes.push(made);
      props.set(made.id, values);
      return made;
    };
    if (prediction && stations && rounding && night && packing) {
      props.set(prediction.id, {
        status01: "done0001",
        due00001: "2026-12-20",
        area0001: ["maths001"],
        checked1: true,
      });
      props.set(stations.id, { status01: "doing001", due00001: "2026-12-29" });
      props.set(rounding.id, {
        status01: "done0001",
        area0001: ["maths001", "chart001"],
        checked1: true,
      });
      stations.body = `One mixed, one diurnal, one with a gap. #stations #data/open\n\n- [x] A mixed one\n- [ ] A diurnal one, see ${link(prediction)}\n- [ ] One with a gap\n\n> [!tip] Where to look\n> The port authorities publish theirs as plain text.\n\n> [!toggle]- Stations we left out\n> Two of them moved during the record.`;
      rounding.body = `Round to the nearest minute, not down. It follows from ${link(prediction)}. #rounding\n\n> [!warning]\n> Rounding twice moves the time by a whole minute.\n\n---\n\nWhat to bring stays as it is.`;
      night.body += `\n\nThe same red is in ${link(packing)}. #light`;
      packing.body += `\n\nBefore leaving, look at ${link(stations)}. #field`;
      const chart = add(
        "Draw the first chart",
        `Start from ${link(rounding)} and ${link(night)}. #chart`,
        3,
        12,
        { status01: "todo0001", due00001: "2027-01-04", area0001: ["chart001"] },
      );
      add("Ask the harbour master", `About ${link(stations)}. #stations`, 4, 40, {
        status01: "todo0001",
      });
      const kinds = page(
        3,
        "Numerals that line up",
        `Tabular figures for ${link(chart)}. #chart #type`,
        [],
        0,
        160,
      );
      notes.push(kinds);
      const meeting = add(
        "Station visit",
        "## {{date}}\n\n- [ ] Read the gauge\n- [ ] Photograph the plate\n",
        5,
        50,
      );
      templates.add(meeting.id);
    }
    // ?lights=500 fills the notebooks with linked pages, to see how the map does with many.
    const things = ["Gauge", "Sill", "Beacon", "Mooring", "Neap", "Channel", "Buoy", "Chart"];
    const more: Page[] = [];
    for (let i = 0; i < Number(start.get("lights") ?? 0); i++) {
      const at = Math.floor(((i * 7) % 10) / 3);
      // Mostly to the early pages of its own notebook, as people do, and sometimes elsewhere.
      const own = more.filter((_, n) => n % 10 === i % 10).slice(0, 40);
      const other = i % 6 === 0 ? more[(i * 13) % Math.max(i, 1)] : undefined;
      const to = [own[Math.floor((((i * 31) % 97) ** 2 / 9409) * own.length)], other];
      const links = i % 9 === 8 ? [] : to.filter((n) => n !== undefined);
      const body = `${links.map(link).join(" and ")} #${things[(i * i) % 8]?.toLowerCase()}`;
      const made = page(at, `${things[i % 8]} ${i + 1}`, body, [], 10 + i, 100 + i);
      more.push(made);
      notes.push(made);
    }
  }

  const pictures = new Map<string, string>();

  type Book = (typeof books)[number] & { hiddenFromAi?: boolean };
  type Page = (typeof notes)[number];
  const live = <T extends { deleted: boolean }>(all: T[]) => all.filter((x) => !x.deleted);
  const theBook = (wanted: string): Book => books.find((b) => b.id === wanted) ?? missing();
  const thePage = (wanted: string): Page => notes.find((n) => n.id === wanted) ?? missing();
  const shownBook = ({ deleted: _, sticky: __, ...b }: Book): Notebook => ({
    ...b,
    pages: live(notes).filter((n) => n.notebookId === b.id).length,
  });
  const shownPage = ({ deleted: _, tint: __, pinned: ___, ...n }: Page): Note => n;
  const shownSticky = ({ deleted: _, ...n }: Page): Sticky => n;
  const wall = (workspaceId: string): Book => {
    let found = books.find((b) => b.sticky && b.workspaceId === workspaceId);
    if (!found) {
      found = { ...book(workspaceId, "Notes", "sand", "book", 0), sticky: true };
      books.push(found);
    }
    return found;
  };
  const stick = (workspaceId: string, title: string, body: string, from: PageSource[], ago = 0) => {
    const notebookId = wall(workspaceId).id;
    const made = { ...page(0, title, body, from, inBook(notebookId).length, ago) };
    notes.push(Object.assign(made, { workspaceId, notebookId }));
    return made;
  };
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

  if (tide && lantern && !empty) {
    for (const { project, title, body, page: at, ago, tint, pinned = false } of STICKY) {
      const from = at ? [{ ...source(id("source"), at[0], at[1], ""), excerpt: null }] : [];
      Object.assign(stick(project ? lantern : tide, title, body, from, ago), { tint, pinned });
    }
  }

  return {
    sticky_list: () =>
      live(notes)
        .filter((n) => theBook(n.notebookId).sticky)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(shownSticky),
    sticky_create: ({ workspaceId, title, body, sources, tint }) =>
      shownSticky(Object.assign(stick(workspaceId, title, body, sources), { tint })),
    sticky_look: ({ id: wanted, tint, pinned }) => {
      Object.assign(thePage(wanted), { tint, pinned });
      return null;
    },
    sticky_to_notebook: ({ id: wanted, toWorkspaceId, notebookId }) => {
      const n = thePage(wanted);
      let to = live(books).find((b) =>
        notebookId ? b.id === notebookId : b.workspaceId === toWorkspaceId && !b.sticky,
      );
      if (!to) {
        to = book(toWorkspaceId, "Notes", "sand", "book", 0);
        books.push(to);
      }
      const position = inBook(to.id).length;
      return shownPage(
        Object.assign(n, { workspaceId: to.workspaceId, notebookId: to.id, position }),
      );
    },
    notebook_list: ({ workspaceId }) =>
      live(books)
        .filter((b) => b.workspaceId === workspaceId && !b.sticky)
        .sort((a, b) => {
          if (a.archived !== b.archived) return a.archived ? 1 : -1;
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          const ap = a.position ?? Number.MAX_SAFE_INTEGER;
          const bp = b.position ?? Number.MAX_SAFE_INTEGER;
          if (ap !== bp) return ap - bp;
          return b.updatedAt - a.updatedAt;
        })
        .map(shownBook),
    notebook_create: ({ workspaceId, title, color, symbol, texture }) => {
      const added = {
        ...book(workspaceId, title, color, symbol, 0),
        texture,
        favorite: false,
        pinned: false,
      };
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
      const target = theBook(id);
      target.favorite = favorite;
      target.pinned = favorite;
      return null;
    },
    notebook_set_pinned: ({ id, pinned }) => {
      const target = theBook(id);
      target.pinned = pinned;
      target.favorite = pinned;
      return shownBook(target);
    },
    notebook_set_archived: ({ id, archived }) => {
      const target = theBook(id);
      target.archived = archived;
      return shownBook(target);
    },
    notebook_set_hidden_from_ai: ({ id, hidden }) => {
      const target = theBook(id);
      target.hiddenFromAi = hidden;
      return shownBook(target);
    },
    notebook_reorder: ({ ids }) => {
      ids.forEach((wanted, i) => {
        const b = books.find((x) => x.id === wanted);
        if (b) b.position = i;
      });
      return null;
    },
    notebook_transfer: ({ id: wanted, toWorkspaceId, mode }) => {
      const src = theBook(wanted);
      if (mode === "move") {
        src.workspaceId = toWorkspaceId;
        src.position = null;
        for (const n of notes) {
          if (n.notebookId === src.id) n.workspaceId = toWorkspaceId;
        }
        return shownBook(src);
      }
      const copy = {
        ...structuredClone(src),
        id: id("notebook"),
        workspaceId: toWorkspaceId,
        title: src.workspaceId === toWorkspaceId ? `${src.title} (copy)` : src.title,
        pinned: false,
        favorite: false,
        archived: false,
        position: null,
        updatedAt: Date.now(),
      };
      books.push(copy);
      for (const n of inBook(src.id)) {
        notes.push({
          ...structuredClone(n),
          id: id("note"),
          workspaceId: toWorkspaceId,
          notebookId: copy.id,
        });
      }
      return shownBook(copy);
    },
    notebook_previews: ({ workspaceId }) =>
      live(books)
        .filter((b) => b.workspaceId === workspaceId && !b.sticky)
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
      target ??= live(books).find((b) => b.workspaceId === workspaceId && !b.sticky);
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
    note_cards: ({ workspaceId }): PageCard[] =>
      list(workspaceId, null).map((n) => ({
        ...{ id: n.id, notebookId: n.notebookId, title: n.title, position: n.position },
        ...{ createdAt: n.createdAt, updatedAt: n.updatedAt },
        tags: [...new Set(tagsIn(n.body).map((t) => t.name))],
        links:
          start.get("links") === "none"
            ? []
            : [...new Set([...n.body.matchAll(PAGE_LINK)].map((m) => m[2] as string))],
        props: props.get(n.id) ?? {},
        template: templates.has(n.id),
        day: days.get(n.id) ?? null,
        tasks: [
          [...n.body.matchAll(/^\s*[-*+] \[x\] /gim)].length,
          [...n.body.matchAll(/^\s*[-*+] \[[ x]\] /gim)].length,
        ],
      })),
    note_mentions: ({ workspaceId, id: wanted }) => {
      const { title } = thePage(wanted);
      return list(workspaceId, null)
        .flatMap((n) => {
          if (n.id === wanted) return [];
          const link = [...n.body.matchAll(PAGE_LINK)].find((m) => m[2] === wanted);
          const at = link ? link.index : title.length > 2 ? n.body.indexOf(title) : -1;
          if (at < 0) return [];
          const text = link?.[0] ?? title;
          const passage = n.body.split("\n").find((l) => l.includes(text)) ?? "";
          const { id: noteId, notebookId } = n;
          return [{ noteId, notebookId, title: n.title, passage, linked: !!link, at, text }];
        })
        .sort((a, b) => Number(b.linked) - Number(a.linked));
    },
    note_set_prop: ({ id: wanted, fieldId, value }) => {
      const { [fieldId]: _, ...rest } = props.get(wanted) ?? {};
      const next = value === null ? rest : { ...rest, [fieldId]: value };
      props.set(wanted, next);
      return next;
    },
    note_set_template: ({ id: wanted, template }) => {
      if (template) templates.add(wanted);
      else templates.delete(wanted);
      return null;
    },
    note_daily: ({ workspaceId, day, title, body }) => {
      const there = live(notes).find((n) => days.get(n.id) === day);
      if (there) return shownPage(there);
      let target = live(books).find((b) => b.daily && b.workspaceId === workspaceId);
      if (!target) {
        target = { ...book(workspaceId, "Daily pages", "slate", "lamp", 0), daily: true };
        books.push(target);
      }
      const made = { ...page(0, title, body, [], 0, 0), workspaceId, notebookId: target.id };
      for (const n of inBook(target.id)) n.position += 1;
      notes.push(made);
      days.set(made.id, day);
      return shownPage(made);
    },
    notebook_set_fields: ({ id: wanted, fields }) =>
      shownBook(Object.assign(theBook(wanted), { fields })),
    notebook_set_arrangement: ({ id: wanted, arrangement }) =>
      shownBook(Object.assign(theBook(wanted), { arrangement })),
    note_import: () => ({
      ...{ pages: 12, notebooks: 3, links: 20, files: 1, leftOut: [], notebookId: null },
      ...{ had: 0, tables: 1 },
    }),
    note_export: ({ workspaceId, notebookId }) => list(workspaceId, notebookId).length,
  };
}
