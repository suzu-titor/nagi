/**
 * Research projects, their sources and highlights. Command name -> [arguments, result],
 * as in `../contracts.ts`, which includes these.
 */
import type {
  AgentProvider,
  CoverColor,
  CoverSymbol,
  CoverTexture,
  Notebook,
  PageCapture,
} from "../contracts";

export type ResearchStatus = "ongoing" | "done";
export interface Research {
  id: string;
  workspaceId: string;
  title: string;
  question: string;
  status: ResearchStatus;
  /** Null once its notebook was deleted. `research_notebook` makes a new one. */
  notebookId: string | null;
  threadId: string | null;
  sources: number;
  unread: number;
  highlights: number;
  lastRead: { id: string; title: string } | null;
  archived: boolean;
  favorite: boolean;
  createdAt: number;
  updatedAt: number;
  openedAt: number;
}
export interface ResearchFolder {
  id: string;
  researchId: string;
  name: string;
}
export type SourceKind = "page" | "selection" | "file" | "note";
export interface ResearchSource {
  id: string;
  researchId: string;
  kind: SourceKind;
  /** One of these three, by kind. A note that was deleted for good leaves none. */
  url: string | null;
  path: string | null;
  noteId: string | null;
  title: string;
  capturedAt: number;
  /** 0 when no text was kept yet. */
  characters: number;
  omitted: PageCapture["omitted"];
  folderId: string | null;
  tags: string[];
  read: boolean;
  openedAt: number | null;
  createdAt: number;
  highlights: number;
}
/** What was read, as it is kept. */
export interface SourceText {
  capturedAt: number;
  blocks: PageCapture["blocks"];
  omitted: PageCapture["omitted"];
}
export interface NewSource {
  kind: SourceKind;
  url: string | null;
  path: string | null;
  noteId: string | null;
  title: string;
  text: SourceText;
}
/** Something chosen for a question, with its texts as they were read. */
export interface Chosen {
  id: string;
  from: SourceKind | "notebook";
  title: string;
  /** One, or each page of a notebook. */
  sources: NewSource[];
}
/** The question being written on the home. Nothing of it was sent. */
export interface QuestionDraft {
  text: string;
  chosen: Chosen[];
  /** Whether Nagi searches the web for it, when the person said so. Null lets Nagi decide. */
  look?: boolean | null;
  /** Null follows the settings, and then `model` and `effort` do too. */
  provider: AgentProvider["id"] | null;
  model: string | null;
  effort: string | null;
}
export interface SourceMatch {
  sourceId: string;
  /** The words around the match, when it is in the kept text. */
  passage: string | null;
  blockId: string | null;
}
export type HighlightColor = "amber" | "green" | "rose" | "violet";
/** Offsets count in the text of a block, as JavaScript does. */
export interface Place {
  blockId: string;
  start: number;
  endBlockId: string;
  end: number;
}
export interface Highlight {
  id: string;
  sourceId: string;
  /** Null when the source was read again and no longer has these words. */
  place: Place | null;
  color: HighlightColor;
  note: string;
  text: string;
  createdAt: number;
  updatedAt: number;
}

type Within = { workspaceId: string };
type One = Within & { id: string };
type InResearch = Within & { researchId: string };

export interface ResearchCommands {
  research_list: [Within, Research[]];
  /** Makes its notebook too, or links into `notebookId` when given. */
  research_create: [
    Within & {
      title: string;
      question: string;
      color: CoverColor;
      symbol: CoverSymbol;
      texture: CoverTexture;
      notebookId?: string | null;
    },
    Research,
  ];
  /** Its notebook is renamed with it while both have the same title. */
  research_update: [
    One & { title: string; question: string; status: ResearchStatus; archived: boolean },
    Research,
  ];
  /** Remembers that it was opened now. */
  research_open: [One, Research];
  research_set_thread: [One & { threadId: string }, null];
  /** Its notebook, made again when it was deleted. */
  research_notebook: [One, Notebook];
  /** Leaves its notebook alone. */
  research_delete: [One, null];
  research_restore: [One, Research];
  research_set_favorite: [One & { favorite: boolean }, null];
  /** As it was saved, or null. */
  research_draft: [Within, QuestionDraft | null];
  /** Null forgets it. */
  research_save_draft: [Within & { draft: QuestionDraft | null }, null];

  research_folder_list: [InResearch, ResearchFolder[]];
  research_folder_create: [InResearch & { name: string }, ResearchFolder];
  research_folder_rename: [InResearch & { id: string; name: string }, null];
  /** Its sources stay, outside any folder. */
  research_folder_delete: [InResearch & { id: string }, null];
  research_folder_restore: [InResearch & { id: string }, null];

  /** In order. Without a research, the newest of the whole project. */
  research_source_list: [Within & { researchId: string | null }, ResearchSource[]];
  /** `added` is false when the research already had that page, file or note. */
  research_source_add: [
    InResearch & { source: NewSource },
    { source: ResearchSource; added: boolean },
  ];
  /** Replaces the kept text. Highlights move to where their words are now. */
  research_source_set_text: [One & { title: string; text: SourceText }, ResearchSource];
  /** `opened` marks it as read. */
  research_source_text: [One & { opened: boolean }, PageCapture["blocks"]];
  research_source_update: [One & { title: string; tags: string[]; read: boolean }, ResearchSource];
  /** The place is among the sources of that folder. Null puts it last. */
  research_source_move: [One & { folderId: string | null; position: number | null }, null];
  research_source_delete: [One, null];
  research_source_restore: [One, ResearchSource];
  research_source_search: [InResearch & { query: string }, SourceMatch[]];

  research_highlight_list: [InResearch, Highlight[]];
  research_highlight_add: [
    Within & { sourceId: string; place: Place; color: HighlightColor; note: string },
    Highlight,
  ];
  research_highlight_update: [One & { color: HighlightColor; note: string }, Highlight];
  research_highlight_delete: [One, null];
  research_highlight_restore: [One, Highlight];
}

// biome-ignore lint/suspicious/noEmptyInterface: nothing is announced yet
export interface ResearchEvents {}
