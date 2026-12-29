/** MOCK RESEARCH. Made-up projects and sources for `pnpm dev:ui` and tests. Development only. */
import type {
  Highlight,
  Place,
  QuestionDraft,
  Research,
  ResearchFolder,
  ResearchSource,
  SourceText,
} from "../lib/commands/research";
import type { FileEntry, PageBlock } from "../lib/contracts";
import { type Handlers, HOUR, id, missing, now, start } from "./mock-tools";

type Kept<T> = T & { deleted: boolean };
type Source = Kept<ResearchSource> & { blocks: PageBlock[] };

const blocksOf = (lines: string[]): PageBlock[] =>
  lines.map((line, i) => {
    const heading = line.startsWith("# ");
    return {
      id: `p${i + 1}`,
      kind: heading ? "heading" : "paragraph",
      level: heading ? 2 : null,
      text: heading ? line.slice(2) : line,
    };
  });

/** The words between two places, with a line break between blocks. */
export function wordsAt(blocks: PageBlock[], place: Place): string {
  const from = blocks.findIndex((b) => b.id === place.blockId);
  const to = blocks.findIndex((b) => b.id === place.endBlockId);
  return blocks
    .slice(from, to + 1)
    .map((b, i) => {
      const last = from + i === to ? place.end : b.text.length;
      return b.text.slice(i === 0 ? place.start : 0, last);
    })
    .join("\n");
}

const nothing = { truncated: false, frames: 0, fields: 0 };

const TEXTS = {
  predictions: [
    "# How tide predictions work",
    "The sea at any harbour rises and falls as a sum of simple waves. Each wave keeps its own pace, set by the moon, the sun and the turning of the earth, and each harbour gives those waves its own heights and delays.",
    "To predict a tide, measure a harbour for long enough to separate the waves, then add them up again for the day you care about. Two dozen waves are enough for most ports.",
    "# What the tables leave out",
    "Weather. A deep low can lift the water by half a metre, and a steady offshore wind can hold it down. Tables give the astronomical tide and nothing else.",
  ],
  harmonics: [
    "# Harmonic constituents",
    "The sea at any harbour rises and falls as a sum of simple waves. Each harbour gives those waves its own heights and delays.",
    "Two dozen waves are enough for most ports. River ports may need sixty.",
    "The largest is the principal lunar wave, which comes round every 12 hours and 25 minutes.",
  ],
  format: [
    "# Station data format",
    "Every station file starts with an epoch in UTC. Heights are in metres above chart datum.",
    "A gap is an empty line. Do not fill it with zeros.",
  ],
  rounding: ["Round to the nearest minute, not down."],
};

const file = (path: string, kind: FileEntry["kind"] = "file"): FileEntry => ({
  ...{ name: path.split("/").at(-1) ?? path, path, kind, size: 240 },
});
const TOP = [file("docs", "directory"), file("package.json"), file("README.md")];
const FILES = [file("docs/rounding.md"), file("docs/stations.md")];

export function researchHandlers(workspaces: string[], books: Handlers): Handlers {
  const [tide] = workspaces;
  const all: Kept<Research>[] = [];
  const folders: Kept<ResearchFolder>[] = [];
  const sources: Source[] = [];
  const marks: Kept<Highlight>[] = [];
  const written = new Map<string, QuestionDraft | null>();
  const live = <T extends { deleted: boolean }>(list: T[]) => list.filter((x) => !x.deleted);
  const find = <T extends { id: string }>(list: T[], wanted: string): T =>
    list.find((x) => x.id === wanted) ?? missing();
  const bare = <T extends { deleted: boolean }>({ deleted: _, ...rest }: T) => rest;

  const notebooks = (workspaceId: string) => books.notebook_list?.({ workspaceId }) ?? [];
  const make = (workspaceId: string, title: string, question: string, ago = 0) => {
    const made: Kept<Research> = {
      ...{ id: id("research"), workspaceId, title, question, status: "ongoing" },
      ...{ notebookId: null, threadId: null, sources: 0, unread: 0, highlights: 0 },
      ...{ lastRead: null, archived: false, favorite: ago === 50, deleted: false },
      ...{ createdAt: now - (ago + 90) * HOUR, updatedAt: Date.now() - ago * HOUR },
      openedAt: Date.now() - ago * HOUR,
    };
    all.push(made);
    return made;
  };
  const add = (researchId: string, from: Partial<ResearchSource>, text: SourceText): Source => {
    const added: Source = {
      ...{ id: crypto.randomUUID(), researchId, kind: "page", url: null, path: null },
      ...{ noteId: null, title: "", folderId: null, tags: [], read: false, openedAt: null },
      ...{ createdAt: Date.now(), highlights: 0, deleted: false },
      ...from,
      ...text,
      characters: text.blocks.reduce((n, b) => n + b.text.length, 0),
    };
    sources.push(added);
    return added;
  };
  const mine = (researchId: string) => live(sources).filter((s) => s.researchId === researchId);
  const marksOf = (sourceId: string) => live(marks).filter((h) => h.sourceId === sourceId);
  const shownSource = ({ blocks: _, ...s }: Source): ResearchSource => ({
    ...bare(s),
    folderId: live(folders).some((f) => f.id === s.folderId) ? s.folderId : null,
    highlights: marksOf(s.id).length,
  });
  const shown = (r: Kept<Research>): Research => {
    const list = mine(r.id);
    const last = list
      .filter((s) => s.openedAt)
      .sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0))[0];
    return {
      ...bare(r),
      notebookId: notebooks(r.workspaceId).some((b) => b.id === r.notebookId) ? r.notebookId : null,
      sources: list.length,
      unread: list.filter((s) => !s.read).length,
      highlights: list.reduce((n, s) => n + marksOf(s.id).length, 0),
      lastRead: last ? { id: last.id, title: last.title } : null,
    };
  };
  const mark = (sourceId: string, place: Place, color: Highlight["color"], note: string) => {
    const made: Kept<Highlight> = {
      ...{ id: id("highlight"), sourceId, place, color, note, deleted: false },
      text: wordsAt(find(sources, sourceId).blocks, place),
      ...{ createdAt: Date.now(), updatedAt: Date.now() },
    };
    marks.push(made);
    return made;
  };

  if (tide && start.get("research") !== "none") {
    const kept = (lines: string[], ago: number): SourceText => ({
      ...{ capturedAt: now - ago * HOUR, blocks: blocksOf(lines), omitted: nothing },
    });
    const web = (url: string, title: string) => ({ url: `https://${url}`, title });
    const tides = make(tide, "Why tides differ", "What makes two harbours an hour apart?", 3);
    tides.notebookId = notebooks(tide)[0]?.id ?? null;
    const theory: Kept<ResearchFolder> = {
      ...{ id: id("folder"), researchId: tides.id, name: "Theory", deleted: false },
    };
    folders.push(theory);
    const first = add(
      tides.id,
      {
        ...web("ocean.example.org/tides/predictions", "How tide predictions work"),
        ...{ read: true, openedAt: now - 3 * HOUR, tags: ["basics"] },
      },
      kept(TEXTS.predictions, 30),
    );
    add(
      tides.id,
      {
        ...web("ocean.example.org/tides/harmonics", "Harmonic constituents"),
        ...{ folderId: theory.id, tags: ["basics", "waves"] },
      },
      kept(TEXTS.harmonics, 28),
    );
    add(
      tides.id,
      web("data.example.net/stations/format", "Station data format"),
      kept(TEXTS.format, 5),
    );
    add(
      tides.id,
      { kind: "file", path: "docs/rounding.md", title: "rounding.md", read: true },
      kept(TEXTS.rounding, 4),
    );
    const at = (blockId: string, start: number, end: number) => ({
      ...{ blockId, start, endBlockId: blockId, end },
    });
    mark(first.id, at("p2", 0, 64), "amber", "The whole idea in one line.");
    mark(first.id, at("p5", 0, 61), "rose", "");
    const lamps = make(tide, "How people read lights at night", "", 50);
    lamps.notebookId = notebooks(tide)[1]?.id ?? null;
    add(
      lamps.id,
      web("lights.example.org/colour", "Colour at night"),
      kept(["Red keeps night vision. White does not."], 50),
    );
    const charts = make(tide, "Chart typography", "Which labels stay readable on a wet deck?", 170);
    charts.notebookId = notebooks(tide)[3]?.id ?? null;
    charts.status = "done";
  }

  const order = (s: Source, folderId: string | null, position: number | null) => {
    const others = mine(s.researchId).filter((x) => x !== s);
    const group = others.filter((x) => shownSource(x).folderId === folderId);
    const before = group[position ?? group.length];
    s.folderId = folderId;
    sources.splice(sources.indexOf(s), 1);
    sources.splice(before ? sources.indexOf(before) : sources.length, 0, s);
  };

  return {
    file_list: ({ path }) => (path ? FILES.filter((f) => f.path.startsWith(`${path}/`)) : TOP),
    file_read: ({ path }) => ({
      ...{ path, text: path.endsWith(".md") ? TEXTS.rounding.join("\n") : "{}", hash: path },
    }),
    research_list: ({ workspaceId }) =>
      live(all)
        .filter((r) => r.workspaceId === workspaceId)
        .sort((a, b) => b.openedAt - a.openedAt)
        .map(shown),
    research_create: ({ workspaceId, title, question, notebookId, ...cover }) => {
      const made = make(workspaceId, title, question);
      made.notebookId =
        notebookId ?? books.notebook_create?.({ workspaceId, title, ...cover }).id ?? null;
      return shown(made);
    },
    research_update: ({ id, workspaceId, ...patch }) => {
      const r = find(live(all), id);
      const book = notebooks(workspaceId).find((b) => b.id === r.notebookId);
      if (book && book.title === r.title) {
        books.notebook_update?.({ ...book, title: patch.title });
      }
      return shown(Object.assign(r, patch, { updatedAt: Date.now() }));
    },
    research_open: ({ id }) => shown(Object.assign(find(live(all), id), { openedAt: Date.now() })),
    research_set_thread: ({ id, threadId }) => {
      find(live(all), id).threadId = threadId;
      return null;
    },
    research_notebook: ({ id, workspaceId }) => {
      const r = find(live(all), id);
      const known = notebooks(workspaceId).find((b) => b.id === r.notebookId);
      const look = { color: "slate", symbol: "book", texture: "cloth" } as const;
      const book =
        known ?? books.notebook_create?.({ workspaceId, title: r.title, ...look }) ?? missing();
      r.notebookId = book.id;
      return book;
    },
    research_delete: ({ id }) => {
      find(live(all), id).deleted = true;
      return null;
    },
    research_set_favorite: ({ id, favorite }) => {
      find(live(all), id).favorite = favorite;
      return null;
    },
    research_draft: ({ workspaceId }) => written.get(workspaceId) ?? null,
    research_save_draft: ({ workspaceId, draft }) => {
      written.set(workspaceId, draft);
      return null;
    },
    research_restore: ({ id }) => shown(Object.assign(find(all, id), { deleted: false })),

    research_folder_list: ({ researchId }) =>
      live(folders)
        .filter((f) => f.researchId === researchId)
        .map(bare),
    research_folder_create: ({ researchId, name }) => {
      const made = { id: id("folder"), researchId, name, deleted: false };
      folders.push(made);
      return bare(made);
    },
    research_folder_rename: ({ id, name }) => {
      find(folders, id).name = name;
      return null;
    },
    research_folder_delete: ({ id }) => {
      find(folders, id).deleted = true;
      return null;
    },
    research_folder_restore: ({ id }) => {
      find(folders, id).deleted = false;
      return null;
    },

    research_source_list: ({ workspaceId, researchId }) => {
      if (researchId) return mine(find(live(all), researchId).id).map(shownSource);
      const open = live(all).filter((r) => r.workspaceId === workspaceId && !r.archived);
      return open
        .flatMap((r) => mine(r.id))
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(shownSource);
    },
    research_source_add: ({ researchId, source: { text, ...from } }) => {
      const same = mine(researchId).find(
        (s) =>
          from.kind !== "selection" &&
          s.kind === from.kind &&
          s.url === from.url &&
          s.path === from.path &&
          s.noteId === from.noteId,
      );
      return { source: shownSource(same ?? add(researchId, from, text)), added: !same };
    },
    research_source_set_text: ({ id, title, text }) => {
      const s = find(live(sources), id);
      const characters = text.blocks.reduce((n, b) => n + b.text.length, 0);
      return shownSource(Object.assign(s, text, { characters, title: title || s.title }));
    },
    research_source_text: ({ id, opened }) => {
      const s = find(live(sources), id);
      if (opened) Object.assign(s, { read: true, openedAt: Date.now() });
      return s.blocks;
    },
    research_source_update: ({ id, title, tags, read }) =>
      shownSource(Object.assign(find(live(sources), id), { title, tags, read })),
    research_source_move: ({ id, folderId, position }) => {
      order(find(live(sources), id), folderId, position);
      return null;
    },
    research_source_delete: ({ id }) => {
      find(live(sources), id).deleted = true;
      return null;
    },
    research_source_restore: ({ id }) =>
      shownSource(Object.assign(find(sources, id), { deleted: false })),
    research_source_search: ({ researchId, query }) => {
      const has = (text: string | null) => !!text?.toLowerCase().includes(query.toLowerCase());
      return mine(researchId).flatMap((s) => {
        const block = s.blocks.find((b) => has(b.text));
        if (!block && ![s.title, s.url, s.path, ...s.tags].some(has)) return [];
        const passage = block ? block.text.slice(0, 160) : null;
        return [{ sourceId: s.id, passage, blockId: block?.id ?? null }];
      });
    },

    research_highlight_list: ({ researchId }) =>
      mine(researchId).flatMap((s) => marksOf(s.id).map(bare)),
    research_highlight_add: ({ sourceId, place, color, note }) =>
      bare(mark(sourceId, place, color, note)),
    research_highlight_update: ({ id, color, note }) =>
      bare(Object.assign(find(live(marks), id), { color, note, updatedAt: Date.now() })),
    research_highlight_delete: ({ id }) => {
      find(live(marks), id).deleted = true;
      return null;
    },
    research_highlight_restore: ({ id }) =>
      bare(Object.assign(find(marks, id), { deleted: false })),
  };
}
