/**
 * Shared contract between the UI and the native core. Every Rust struct that
 * crosses IPC serialises as camelCase and must match these shapes.
 * Change this file only through the integration owner (docs/ARCHITECTURE.md).
 */

import type { AppCommands, AppEvents } from "./commands/apps";
import type {
  BuildCommands,
  BuildEvent,
  BuildEvents,
  BuildItem,
  BuildRun,
  WorkPlace,
} from "./commands/build";
import type { CalendarCommands } from "./commands/calendar";
import type { DictationCommands, DictationEvents } from "./commands/dictation";
import type { HandoffCommands } from "./commands/handoffs";
import type { NewTabCommands, NewTabEvents } from "./commands/newtab";
import type { PageToolCommands, PageToolEvents } from "./commands/page-tools";
import type { ResearchCommands, ResearchEvents } from "./commands/research";
import type { SettingsCommands } from "./commands/settings";
import type { SpaceCommands } from "./commands/spaces";
import type { StickyCommands } from "./commands/sticky";
import type { SystemCommands, SystemEvents } from "./commands/system";
import type { T3Ask, T3Commands, T3Events } from "./commands/t3";
import type { TaskCommands, TaskEvents } from "./commands/tasks";
import type { ThemeCommands } from "./commands/themes";
import type { ThreadCommands, ThreadEvents } from "./commands/threads";
import type { ToolCommands } from "./commands/tools";
import type { UpdateCommands, UpdateEvents } from "./commands/update";
import type { UsageCommands } from "./commands/usage";
import type { WindowCommands, WindowEvents } from "./commands/windows";
import type { Ai } from "./prefs/ai";
import type { Apps } from "./prefs/apps";
import type { Dictation } from "./prefs/dictation";
import type { Frame } from "./prefs/frame";
import type { Look } from "./prefs/look";
import type { NewTabPrefs } from "./prefs/newtab";
import type { Pages } from "./prefs/pages";
import type { Search } from "./prefs/search";
import type { GreetingSky, SkyPrefs } from "./prefs/sky";
import type { General, Performance, Privacy, Writing } from "./prefs/use";
import type { Theme } from "./theme";

export type Layout = "browse" | "research" | "build";
/** What opens beside the conversation in Build. */
export type BuildTool = "browser" | "files" | "editor" | "changes" | "terminal" | "preview";
/** What opens beside a page. `agent` is the conversation. */
export type RightPanel = "notebook" | "agent" | null;

export interface Workspace {
  id: string;
  name: string;
  /** Absolute project folder, or null for a workspace without files. */
  path: string | null;
  /** The user has explicitly allowed running this project's code. */
  trusted: boolean;
  createdAt: number;
  lastOpenedAt: number;
}

/** Saved arrangement for one layout. Sizes are CSS pixels. */
export interface PanelState {
  rail: number;
  railOpen: boolean;
  /** Width of a side panel on the right of the page. */
  right: number;
  /** Width of a side panel on the left of the page. */
  left: number;
  /** The side panel opened last. The name is older than panels on the left. */
  rightPanel: RightPanel;
  /** The other one, when it is open too, on the other side. */
  otherPanel: RightPanel;
  bottom: number;
  bottomOpen: boolean;
  /** Fraction of the document area given to the first pane, 0.2 to 0.8. */
  split: number;
}

/** Where someone is in Research. */
export interface ResearchPlace {
  /** The open research. Null is the home of all of them. */
  id: string | null;
  /** "desk" is the home, or the start of the open research. "page" is the browser. */
  view: "desk" | "reader" | "compare" | "page";
  /** The source in the reader. */
  sourceId: string | null;
  /** The sources side by side in a comparison. */
  beside: string[];
  /** What the left column lists while a research is open. */
  list: "sources" | "highlights" | "tabs";
}

/** Where a conversation was made, or was filed by the person. It gives no rights. */
export type Origin = Layout;

/** Which conversations a list shows. The first five say from where, the others in what state. */
export type TalkFilter =
  "mode" | "all" | Origin | "needs" | "working" | "unread" | "favorites" | "settled" | "archived";

/** What Browse, Research and Build each remember about their own conversations. */
export interface TalkState {
  /** The one that was open last. Null is a new one. */
  threadId: string | null;
  filter: TalkFilter;
  /** What the next new conversation starts with. Null follows the settings. */
  provider: AgentProvider["id"] | null;
  model: string | null;
  effort: string | null;
  /** Null leaves it to the provider's own set-up. */
  fast?: boolean | null;
}

/** A message put aside before it was sent. */
export interface AsideMessage {
  id: string;
  at: number;
  text: string;
  attachments: ContextAttachment[];
}

/** Build's panels beside one conversation. Numbers count into `tools`. */
export interface KeptFrame {
  tools: BuildTool[];
  active: number | null;
  split: number | null;
  panel: boolean;
  maximized: boolean;
  terminal: boolean;
  details: boolean;
}

export interface SessionState {
  version: 1;
  layout: Layout;
  activeTabId: string | null;
  /** Second document pane, when split. */
  splitTabId: string | null;
  talks: Record<Layout, TalkState>;
  /** Null shows the notebook library. */
  openNotebookId: string | null;
  openNoteId: string | null;
  /** The notebook covers the page instead of sitting beside it. */
  notebookFull: boolean;
  research: ResearchPlace;
  openFiles: string[];
  activeFile: string | null;
  previewUrl: string | null;
  /** Unsaved editor buffers keyed by project-relative path. */
  drafts: Record<string, { text: string; baseHash: string }>;
  /** Messages for Build put aside for later, newest first. */
  aside: AsideMessage[];
  /** Null leaves the whole width to the conversation. */
  buildTool: BuildTool | null;
  /** What stood open in Build beside each conversation. The empty key is a new one's. */
  buildFrames: Record<string, KeptFrame>;
  panels: Record<Layout, PanelState>;
}

export type MediaAct = "play" | "pause" | "next" | "previous" | "seek" | "float";
/** The words in it are the page's own. */
export interface PlayingMedia {
  playing: boolean;
  /** In seconds. */
  at: number;
  /** Null for a broadcast. */
  length: number | null;
  title: string;
  artist: string;
  /** Whether the page can go to another one. */
  next: boolean;
  previous: boolean;
  /** Whether it is a video that can leave its page, and whether it has. */
  floats: boolean;
  floating: boolean;
  workspaceId: string;
}

export interface Tab {
  id: string;
  workspaceId: string;
  /** "nagi:newtab" for the new tab page, otherwise http(s). */
  url: string;
  title: string;
  position: number;
  pinned: boolean;
  scrollY: number;
  lastActiveAt: number;
  /** The group it is in. A pinned tab is in none. */
  groupId?: string | null;
  /** How loud it is, from 0 to 100. Absent is 100. */
  volume?: number;
  muted?: boolean;
}

export type GroupColor =
  "grey" | "red" | "orange" | "yellow" | "green" | "teal" | "purple" | "pink";

/** Tabs of a project that belong together. */
export interface TabGroup {
  id: string;
  workspaceId: string;
  /** Empty until somebody names it. */
  name: string;
  color: GroupColor;
  collapsed: boolean;
}

export interface TabRuntime {
  id: string;
  url: string;
  title: string;
  favicon: string | null;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** False until first shown after launch, and after idle suspension. */
  live: boolean;
  audible: boolean;
  /** Whether the page has put anything on the screen yet. */
  drawn?: boolean;
  /** 1 is the size the site made it. */
  zoom: number;
  /** True when WebView2 is showing a safety warning instead of the site. */
  warning?: boolean;
  /** The person went on to it although its certificate could not be verified. */
  unverified?: boolean;
  error: { code: string; message: string } | null;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Pixels of the screen to one of these. Without it the window's own scale is used. */
  scale?: number;
}

export interface NoteSource {
  /** Credentials, known secret parameters and fragments removed. */
  url: string;
  title: string;
  capturedAt: number;
}

/** Where something in a note came from. Belongs to one note. */
export interface PageSource extends NoteSource {
  /** 6 to 12 of a-z and 0-9, unique in the note. The body cites it as `[^id]`. */
  id: string;
  /** The cited passage as it read when captured, up to 2,000 characters. */
  excerpt: string | null;
}

export type CoverSymbol =
  | "wave"
  | "leaf"
  | "lamp"
  | "compass"
  | "flask"
  | "book"
  | "gear"
  | "star"
  | "house"
  | "pencil"
  | "code"
  | "globe"
  | "coin"
  | "heart"
  | "note"
  | "camera"
  | "plane"
  | "cup"
  | "people"
  | "paw";
export type CoverColor = "sand" | "blue" | "rose" | "green" | "violet" | "amber" | "slate" | "teal";

export type CoverTexture = "cloth" | "paper";

export interface Notebook {
  id: string;
  workspaceId: string;
  title: string;
  color: CoverColor;
  symbol: CoverSymbol;
  texture: CoverTexture;
  /** Changes with the picture. `notebook_picture` has the picture itself. */
  picture: string | null;
  pages: number;
  favorite: boolean;
  pinned?: boolean;
  archived?: boolean;
  position?: number | null;
  sources?: number;
  researchCount?: number;
  createdAt: number;
  updatedAt: number;
  /** What every page in it has a value for. */
  fields: Field[];
  arrangement: Arrangement;
  /** The one that holds the page of each day. */
  daily: boolean;
  /** No assistant is given anything of it. */
  hiddenFromAi?: boolean;
}

export interface Choice {
  id: string;
  name: string;
  color: CoverColor;
}

export type FieldKind = "text" | "number" | "date" | "check" | "choice" | "choices";

/** A property of a notebook's pages. */
export interface Field {
  id: string;
  name: string;
  kind: FieldKind;
  options: Choice[];
}

/** An option is kept by its id, several as a list, and a day as `2026-12-26`. */
export type PropValue = string | number | boolean | string[];
export type Props = Record<string, PropValue>;

/** How the pages of a notebook are shown when all of them are in sight. */
export interface Arrangement {
  view?: "table" | "board";
  /** A field's id, "title" or "updated". */
  sort?: string;
  down?: boolean;
  /** The field whose options are the columns of the board. */
  group?: string;
}

/** A page without its text. */
export interface PageCard {
  id: string;
  notebookId: string;
  title: string;
  position: number;
  createdAt: number;
  updatedAt: number;
  tags: string[];
  /** The pages its text points to. */
  links: string[];
  props: Props;
  template: boolean;
  /** The day a daily page is about. */
  day: string | null;
  /** Ticked tasks, and all of them. */
  tasks: [number, number];
}

/** A place where another page speaks of this one. */
export interface Mention {
  noteId: string;
  notebookId: string;
  title: string;
  passage: string;
  /** False when the page only has the words, and no link. */
  linked: boolean;
  /** Where the words are in the page's text, and how they are written. */
  at: number;
  text: string;
}

/** What became of a folder of Markdown. */
export interface Imported {
  pages: number;
  notebooks: number;
  links: number;
  files: number;
  leftOut: string[];
  notebookId: string | null;
  /** Pages of this import that were here already. With any, nothing is brought unless asked again. */
  had: number;
  /** Tables (CSV files) whose rows have no pages, so they stayed where they are. */
  tables: number;
}

/** The start of the page of a notebook that changed last, as Markdown. */
export interface NotebookPreview {
  notebookId: string;
  noteId: string;
  title: string;
  text: string;
}

/** One page of a notebook. */
export interface Note {
  id: string;
  workspaceId: string;
  notebookId: string;
  title: string;
  /** Markdown. Cites `sources` as `[^id]` and other notes as `[Title](nagi:note/ID)`, see `PAGE_LINK`. */
  body: string;
  sources: PageSource[];
  /** Order within the notebook, from 0. */
  position: number;
  createdAt: number;
  updatedAt: number;
}

/** A passage the user chose to keep, pulled from a page by the native host. */
export interface SelectionCapture {
  tabId: string;
  text: string;
  source: NoteSource;
  truncated: boolean;
}

export interface PageBlock {
  /** "p1", "p2" and so on, in reading order. Unique in one capture. */
  id: string;
  kind: "heading" | "paragraph" | "list" | "quote" | "code" | "table";
  /** 1 to 6 for headings. */
  level: number | null;
  text: string;
}

/** What Nagi read from one page when asked to. Later changes to the page do not alter it. */
export interface PageCapture {
  id: string;
  tabId: string;
  scope: "page" | "selection";
  source: NoteSource;
  blocks: PageBlock[];
  /** Characters across all blocks. */
  characters: number;
  /** What is missing. All zero and false for a complete read. */
  omitted: {
    truncated: boolean;
    frames: number;
    fields: number;
    /** Pages of a PDF that are pictures without text. */
    scans?: number;
    /** A video whose page keeps its transcript shut, or offers none. */
    transcript?: "closed" | "missing";
  };
}

/** Exactly what will be sent. Content is snapshotted when attached. */
export type ContextAttachment =
  | {
      kind: "page" | "selection";
      id: string;
      title: string;
      /** "S1", "S2" and so on. Stays with this source for the whole conversation. */
      label: string;
      source: NoteSource;
      tabId: string;
      blocks: PageBlock[];
      omitted: PageCapture["omitted"];
    }
  | {
      kind: "note";
      id: string;
      title: string;
      content: string;
      sources: PageSource[];
      /** Only the selected part of the note. */
      part?: boolean;
    }
  | { kind: "file"; id: string; title: string; path: string; content: string }
  /** A file or folder of the project the agent is pointed to. It reads it itself. */
  | { kind: "path"; id: string; title: string; path: string; folder: boolean }
  /** Pasted, dropped or chosen. The core keeps the bytes under `id`. */
  | { kind: "image" | "upload"; id: string; title: string; type: string; bytes: number }
  /** What the person said about lines of a change. */
  | {
      kind: "comment";
      id: string;
      title: string;
      path: string;
      side: "old" | "new";
      from: number;
      to: number;
      quote: string;
      text: string;
    }
  /** Lines marked in a terminal. */
  | { kind: "terminal"; id: string; title: string; content: string }
  /** A part of a page the person pointed at. */
  | {
      kind: "element";
      id: string;
      title: string;
      url: string;
      selector: string;
      html: string;
      styles: string;
      text: string;
      /** An "image" attachment that shows it. */
      image: string | null;
    }
  /** What a helper reported back. `id` is its run. */
  | { kind: "result"; id: string; title: string; content: string };

export interface Bookmark {
  id: string;
  workspaceId: string | null;
  url: string;
  title: string;
  /** The folders it lies in, from the outside in. Empty outside any. */
  folder: string[];
  createdAt: number;
}

export interface Shortcut {
  id: string;
  url: string;
  title: string;
}

export interface Settings {
  theme: "system" | "light" | "dark";
  greeting: GreetingSky;
  sky: SkyPrefs;
  reduceTransparency: boolean;
  showClock: boolean;
  searchUrl: string;
  shortcuts: Shortcut[];
  pinnedSites: Shortcut[];
  /** Minutes before a background tab is suspended. 0 disables. */
  suspendAfterMinutes: number;
  /** Each section is described, defaulted and repaired in `src/lib/prefs`. */
  general: General;
  search: Search;
  look: Look;
  frame: Frame;
  pages: Pages;
  newTab: NewTabPrefs;
  apps: Apps;
  ai: Ai;
  privacy: Privacy;
  performance: Performance;
  writing: Writing;
  dictation: Dictation;
  /** Shortcuts the person changed, by command. Null takes the keys off it. */
  keys: Record<string, string | null>;
  customThemes: Theme[];
  /** False only until the welcome of a first start is finished or skipped. */
  welcomed: boolean;
}

export interface FileEntry {
  name: string;
  /** Project-relative, forward slashes. */
  path: string;
  kind: "file" | "directory";
  size: number;
}

export interface FileContent {
  path: string;
  text: string;
  /** SHA-256 of the bytes on disk; pass back on save to detect outside edits. */
  hash: string;
}

export interface GitFile {
  path: string;
  /** Two-letter porcelain status. */
  status: string;
}

export interface GitStatus {
  repository: boolean;
  branch: string | null;
  files: GitFile[];
}

export interface AgentModel {
  id: string;
  name: string;
  efforts: string[];
  /** A faster way that uses more of the plan. `usual` when the person's own set-up asks for it. */
  fast?: { note: string; usual: boolean } | null;
}
/** "checking" is one that takes long to say it. "agent:providers" follows when it has. */
export type ProviderConnectionState =
  "connected" | "checking" | "connect" | "setup_required" | "unavailable";

export interface AgentProvider {
  id: "claude" | "codex" | "grok" | "gemini" | "kimi";
  name: string;
  /** Can be used to build. */
  available: boolean;
  version: string | null;
  /** Plain-language reason when unavailable. */
  reason: string | null;
  /** Null when questions can be asked with every tool turned off. Otherwise says why not. */
  readingReason: string | null;
  /** Null when a build can hand work to helpers. Otherwise says why not. */
  helpersReason: string | null;
  /** Can ask before it changes a file in its copy. */
  asksEdits: boolean;
  /** How hard it can be told to think with its own default model. Empty when it can't be told. */
  efforts: string[];
  /** Choices besides the account's own default. */
  models: AgentModel[];
  /** What the model is called that it takes by itself, where it says so. */
  ownModel?: string | null;
  /** Connection state reported by the tool's own status command. */
  state?: ProviderConnectionState;
  /** Account or plan reported by the tool's own status command, never read from secret files. */
  account?: string | null;
  /** Whether the program was found on this computer. */
  installed?: boolean;
  /** Official user-level installer command (no administrator rights), shown before running. */
  installCommand?: string | null;
  /** Official sign-in command. Its page opens in a window. */
  loginCommand?: string | null;
  /** Note about subscription vs separate API key billing. */
  billingNote?: string | null;
}

/**
 * `ask` has no tools at all: it sees only the text it is sent. `build` runs a
 * coding agent in a separate copy of a trusted project.
 */
export type RunMode = "ask" | "build";
/** "queued" waits for a free worker. "interrupted" was cut off when Nagi closed. */
export type AgentRunState =
  "queued" | "running" | "waiting" | "done" | "failed" | "cancelled" | "interrupted";

/**
 * "open" waits for a decision. "merged" went into the lead's own changes.
 * "continued" was carried on by a later turn in the same conversation. "elsewhere" is
 * a copied message, whose changes belong to the conversation it was copied from.
 */
export type ReviewState =
  "none" | "open" | "accepted" | "rejected" | "merged" | "continued" | "elsewhere";

export type AgentEvent = {
  runId: string;
  threadId: string;
  at: number;
  /** Counts every event of a run from 1, in the order they happened. */
  seq: number;
} /** `review` comes with the last event, once the changes are known. Nothing follows it. */ & (
  | { kind: "state"; state: AgentRunState; message: string | null; review?: ReviewState }
  | { kind: "text"; text: string }
  | { kind: "tool"; name: string; detail: string }
  | { kind: "approval"; requestId: string; name: string; detail: string }
  /** Answered here, or closed because the run ended. */
  | { kind: "answered"; requestId: string; answer: ApprovalAnswer; said?: string | null }
  /** The person changed what this build may do without asking. */
  | { kind: "permission"; permission: Permission }
  | BuildEvent
);

/**
 * What a build may do without asking. "all": commands and changes to files wait for the
 * person. "edits": only commands do. "auto": nothing does.
 */
export type Permission = "all" | "edits" | "auto";

export type AgentItem =
  { kind: "text"; text: string } | { kind: "tool"; name: string; detail: string } | BuildItem;

export interface AgentQuestion {
  requestId: string;
  name: string;
  detail: string;
}
export type ApprovalAnswer = "allowed" | "refused" | "expired";
/** Kept with the run after it ends. */
export interface AgentApproval extends AgentQuestion {
  /** Null while waiting for the person. */
  answer: ApprovalAnswer | null;
  askedAt: number;
  /** What the person said along with a no. */
  said: string | null;
}

/** Something that waits for a yes or no, in any project, with who asks. */
export interface OpenQuestion extends AgentQuestion {
  runId: string;
  askedAt: number;
  workspaceId: string;
  /** The conversation it belongs to, which for a helper is its lead's. */
  threadId: string;
  title: string;
  /** The helper that asks, if it is one. */
  helper: string | null;
  /** Where its build works, as recorded when it began. */
  place?: WorkPlace | null;
  /** Asked in Build's own service, where the answer goes. */
  service?: T3Ask;
}

/** The part of a note a reply may replace. Nothing changes until the person says so. */
export interface NoteTarget {
  noteId: string;
  /** The selected text when asked. Replacing needs it to still be there. */
  original: string;
  action: "rewrite" | "brief" | "summary" | "explain" | "compare" | "ask";
  /** What became of the reply. */
  outcome: "open" | "replaced" | "inserted" | "dismissed";
}

/** One message and its reply. Saved, and never run again after a restart. */
export interface AgentRun {
  id: string;
  threadId: string;
  workspaceId: string;
  mode: RunMode;
  provider: AgentProvider["id"];
  model: string | null;
  effort: string | null;
  /** What the person typed, or the task a lead handed over. */
  text: string;
  context: ContextAttachment[];
  /** Ids of the earlier messages that were sent along. `run_prompt` has the exact text. */
  earlier: string[];
  target: NoteTarget | null;
  state: AgentRunState;
  message: string | null;
  transcript: AgentItem[];
  approvals: AgentApproval[];
  /** Null before it began, and for questions. */
  permission: Permission | null;
  /** The last event this already includes. */
  seq: number;
  review: ReviewState;
  /** A helper's report already reached its lead. */
  reported: boolean;
  /** Files added to the project when `review` is "accepted". */
  acceptedPaths: string[];
  queuedAt: number;
  /** Null when it never got to run. */
  startedAt: number | null;
  endedAt: number | null;
  /** Null for questions, and for builds from before Nagi 0.9. */
  build?: BuildRun | null;
}

/** An unsent message. Never sent automatically. */
export interface ThreadDraft {
  text: string;
  attachments: ContextAttachment[];
  mode: RunMode;
  /** Null follows the settings, and then `model` and `effort` do too. */
  provider: AgentProvider["id"] | null;
  model: string | null;
  effort: string | null;
  /** Null leaves it to the provider's own set-up. */
  fast?: boolean | null;
  /** Lets the lead hand work to helpers. */
  helpers: boolean;
  /** Null is as many as the settings allow. */
  helpersAtOnce: number | null;
  /** Null follows the settings. */
  permission: Permission | null;
  /** Ids of earlier runs and sources the person took off the next message. */
  left: string[];
  /** Sends earlier reading along with a build request. Off unless chosen. */
  withReading: boolean;
  /** Null follows the settings. Settled with the first build. */
  place?: WorkPlace | null;
}

export interface Thread {
  id: string;
  workspaceId: string;
  title: string;
  /** Kept only until Nagi closes, unless moved to a project. */
  temporary: boolean;
  /** Set on a helper's thread: the conversation that handed the work over. */
  parentThreadId: string | null;
  /** The lead's run, or null when a person handed the work over by hand. */
  parentRunId: string | null;
  /** Null is a conversation from before origins that nobody has filed. */
  origin: Origin | null;
  /** Where its builds work. Null until the first one, and then it follows the settings. */
  place?: WorkPlace | null;
  createdAt: number;
  updatedAt: number;
}

export interface ThreadSummary extends Thread {
  /** State of the latest run, or null before the first. */
  state: AgentRunState | null;
  /** Something here or in a helper waits for permission. */
  needsAnswer: boolean;
  /** Helpers that are queued, working or waiting. */
  helpersActive: number;
  /** Changes from this thread or its helpers wait for a decision. */
  reviewOpen: boolean;
  /** The latest build ended by asking the person something. */
  asks: boolean;
  /** When something last happened in it. */
  activeAt: number;
  pinned: boolean;
  /** The person is done with it for now. A new message brings it back. */
  settled: boolean;
  /** Out of the list, but still found by searching. */
  archived: boolean;
  /** It ended after the person last looked. */
  unread: boolean;
  /** Of the latest run. Null before the first. */
  mode: RunMode | null;
  provider: AgentProvider["id"] | null;
  model: string | null;
  /** The branch the latest build started from. */
  branch: string | null;
  /** How many helpers it ever had. */
  helpers: number;
  /** When a snoozed conversation wakes (-1 means indefinitely). */
  snoozedUntil?: number | null;
  /** When a snoozed conversation woke up, until seen. */
  wokeAt?: number | null;
  /** Manual order within Pinned or Active. */
  sortOrder?: number | null;
  /** Whether automatic settling applies to this conversation. Defaults to true. */
  autoSettle?: boolean;
  /** When the active run began (or queued), for live elapsed seconds. */
  workingStartedAt?: number | null;
  /** First non-empty line of an unsent draft, if any. */
  draftText?: string | null;
  /** Optional named conversation group. */
  groupId?: string | null;
  /** Worktree folder path when this conversation works in a dedicated worktree. */
  worktreePath?: string | null;
  /** Linked pull request summary, when known. */
  pullRequest?: {
    number: number;
    state: "open" | "draft" | "merged" | "closed";
    url: string;
  } | null;
}

export interface ThreadContent {
  thread: Thread;
  /** Set on a copy, while the conversation it was made from exists. */
  copiedFrom: { threadId: string; workspaceId: string; title: string } | null;
  /** The program it was brought over from, such as "T3 Code". */
  broughtFrom: string | null;
  draft: ThreadDraft;
  /** Oldest first. */
  runs: AgentRun[];
  /** Helpers' threads, oldest first. Helpers never have helpers. */
  helpers: { thread: Thread; runs: AgentRun[] }[];
}

export interface AgentProposal {
  runId: string;
  files: (GitFile & {
    /**
     * "changed": the project's copy was edited since the run started.
     * "conflict": this file's changes no longer fit.
     */
    fit: "clean" | "changed" | "conflict";
    /** Other runs with undecided changes to the same file. */
    alsoIn: string[];
  })[];
  diff: string;
}

export interface AppErrorShape {
  code: string;
  message: string;
}

/** Command name -> [arguments, result]. */
export interface Commands
  extends AppCommands,
    TaskCommands,
    ToolCommands,
    UsageCommands,
    HandoffCommands,
    ResearchCommands,
    ThreadCommands,
    NewTabCommands,
    CalendarCommands,
    SystemCommands,
    UpdateCommands,
    ThemeCommands,
    SettingsCommands,
    PageToolCommands,
    WindowCommands,
    BuildCommands,
    T3Commands,
    DictationCommands,
    SpaceCommands,
    StickyCommands {
  app_ready: [undefined, null];
  /** Matches the title bar and pages to the interface. Colours are 0xRRGGBB. */
  app_appearance: [{ dark: boolean; bar: number; ink: number }, null];
  /** Closes Nagi. Call only after everything is saved. */
  app_quit: [undefined, null];
  /** Something needs an answer before Nagi can close. Ends the four seconds. */
  /** Said at once when closing begins, so that Nagi is not ended while it saves. */
  app_saving: [undefined, null];
  app_stay: [undefined, null];
  /** Answers a right click: the row of WebView2's list that was chosen, or none. */
  menu_done: [{ token: number; command: number | null }, null];
  workspace_list: [undefined, Workspace[]];
  workspace_open_folder: [{ path: string }, Workspace];
  workspace_create_sample: [undefined, Workspace];
  /** `follows` is set by a window that goes along with another one. */
  workspace_touch: [{ id: string; follows?: boolean }, Workspace];
  workspace_set_trusted: [{ id: string; trusted: boolean }, Workspace];
  workspace_forget: [{ id: string }, null];
  /** The one place for browsing without a project. Has no folder. */
  workspace_browsing: [undefined, Workspace];
  session_load: [{ workspaceId: string }, SessionState | null];
  session_save: [{ workspaceId: string; state: SessionState }, null];
  /** As it was saved. `normalizeSettings` completes it. */
  settings_load: [undefined, unknown];
  /** A message to show if saved data had to be repaired at startup. */
  storage_recovery: [undefined, string | null];
  /** A one-time message if some browsing data could not be carried over after updating to Chromium. */
  migration_notice: [undefined, string | null];
  settings_save: [{ settings: Settings }, null];

  tab_list: [{ workspaceId: string }, Tab[]];
  /** Preview tabs are left out of tab_list and are never reopened. */
  tab_create: [{ workspaceId: string; url: string; preview?: boolean }, Tab];
  tab_close: [{ id: string }, null];
  tab_reopen: [{ workspaceId: string; id?: string }, Tab | null];
  tab_set_pinned: [{ id: string; pinned: boolean }, null];
  /** `groups` says which group each tab is in, where that changes too. */
  tab_reorder: [{ workspaceId: string; ids: string[]; groups?: (string | null)[] }, null];
  /** False when the page made a sound that cannot be turned down until it is loaded again. */
  tab_set_sound: [{ id: string; volume: number; muted: boolean }, boolean];
  /** What the tab plays or has paused, as its page says. */
  tab_media: [{ id: string }, PlayingMedia | null];
  /** Answers with what is so after it. `to` is for seeking, in seconds. */
  tab_media_act: [{ id: string; act: MediaAct; to?: number }, PlayingMedia | null];
  tab_group_list: [{ workspaceId: string }, TabGroup[]];
  tab_group_create: [{ workspaceId: string; color: GroupColor }, TabGroup];
  tab_group_save: [{ id: string; name: string; color: GroupColor; collapsed: boolean }, null];
  /** Its tabs stay. */
  tab_group_remove: [{ id: string }, null];
  bookmark_list: [{ workspaceId: string | null }, Bookmark[]];
  bookmark_add: [{ workspaceId: string | null; url: string; title: string }, Bookmark];
  bookmark_remove: [{ id: string }, null];
  /** All of them or none. */
  bookmark_remove_many: [{ ids: string[] }, null];

  /**
   * Creates the native surface if needed, positions and shows it, with `under` beneath the
   * interface. False when the page has not drawn anything yet.
   */
  browser_show: [{ id: string; bounds: Bounds; under?: boolean }, boolean];
  browser_set_bounds: [{ id: string; bounds: Bounds }, null];
  browser_hide: [{ id: string }, null];
  /** Hides every native surface, for example when switching workspace. */
  browser_hide_all: [undefined, null];
  /** Loads a page without showing it, laid out for the place of the page `beside`. */
  browser_prepare: [{ id: string; beside: string }, null];
  /** PNG data URL shown in place of a surface while an overlay covers it. */
  browser_snapshot: [{ id: string }, string | null];
  /** A smaller picture, for when the page has been away. */
  browser_keepsake: [{ id: string }, string | null];
  browser_navigate: [{ id: string; url: string }, null];
  browser_back: [{ id: string }, null];
  browser_forward: [{ id: string }, null];
  browser_reload: [{ id: string }, null];
  /** Where a tab has been. `at` is the page it is on now. */
  browser_trail: [
    { id: string },
    { at: number; pages: { entry: number; title: string; url: string }[] },
  ];
  browser_go_to: [{ id: string; entry: number }, null];
  /** The browser's own windows for a page. */
  browser_tool: [{ id: string; tool: "print" | "save" | "inspect" }, null];
  /** Yes to the program that this tab's page asked for last. */
  browser_open_outside: [{ id: string; scheme: string }, null];
  /** Loads a page held back by its certificate, for as long as Nagi runs. */
  browser_go_anyway: [{ id: string }, null];
  browser_site: [{ id: string }, { cookies: number }];
  /** Forgets all the site keeps on this computer, and loads its page again. */
  browser_clear_site: [{ id: string }, null];
  browser_stop: [{ id: string }, null];
  browser_focus: [{ id: string }, null];
  /** Returns keyboard focus to the trusted UI. */
  browser_focus_ui: [undefined, null];
  browser_capture_selection: [{ id: string }, SelectionCapture | null];
  /**
   * Reads the selection or the page's visible text, once. Null when nothing is
   * selected. Also reads an open tab that is not on screen. Fails with
   * "page_changed" if the tab moved on meanwhile, "unreadable" for pages without text,
   * "unavailable" for a tab that is not loaded, "not_allowed" for a site the person
   * turned off, "person_check" for a page that first asks whether a person is there,
   * "warning_page" for a browser safety warning instead of the site,
   * and "pdf_scanned", "pdf_locked", "pdf_large", "pdf_damaged" or "pdf_selection".
   */
  browser_read: [
    { workspaceId: string; id: string; scope: "page" | "selection" },
    PageCapture | null,
  ];
  /** Finds a captured passage in an open tab of this project, scrolls to it and marks it. */
  browser_reveal: [
    { workspaceId: string; tabId: string | null; url: string; text: string },
    /**
     * "changed": the page is open but no longer has this text. "hidden": it is
     * open in a tab that is not on screen, so show that tab and ask again.
     * "unmarked": it is a PDF, in which nothing can be marked.
     */
    {
      status: "shown" | "changed" | "hidden" | "not_open" | "unmarked";
      tabId: string | null;
    },
  ];

  notebook_list: [{ workspaceId: string }, Notebook[]];
  notebook_set_hidden_from_ai: [{ workspaceId: string; id: string; hidden: boolean }, Notebook];
  /** Every id that is of a notebook hidden from AI. */
  ai_unseen: [undefined, string[]];
  /** Fails, with what to do about it, when something hidden from AI is among these. */
  ai_check: [{ context: ContextAttachment[] }, null];
  notebook_create: [
    {
      workspaceId: string;
      title: string;
      color: CoverColor;
      symbol: CoverSymbol;
      texture: CoverTexture;
    },
    Notebook,
  ];
  notebook_update: [
    {
      workspaceId: string;
      id: string;
      title: string;
      color: CoverColor;
      symbol: CoverSymbol;
      texture: CoverTexture;
    },
    Notebook,
  ];
  /** A PNG, JPEG or WebP in base64, at most 2 MB. Null takes the picture off. */
  notebook_set_picture: [{ workspaceId: string; id: string; data: string | null }, Notebook];
  /** The picture as a data address. Null when there is none. */
  notebook_picture: [{ workspaceId: string; id: string }, string | null];
  /** Also hides its pages. Both come back with notebook_restore. */
  notebook_delete: [{ workspaceId: string; id: string }, null];
  notebook_restore: [{ workspaceId: string; id: string }, Notebook];
  /** One for each notebook with something in it, changed last first. */
  notebook_previews: [{ workspaceId: string }, NotebookPreview[]];
  notebook_set_favorite: [{ workspaceId: string; id: string; favorite: boolean }, null];
  notebook_set_pinned: [{ workspaceId: string; id: string; pinned: boolean }, Notebook];
  notebook_set_archived: [{ workspaceId: string; id: string; archived: boolean }, Notebook];
  notebook_reorder: [{ workspaceId: string; ids: string[] }, null];
  notebook_transfer: [
    { workspaceId: string; id: string; toWorkspaceId: string; mode: "move" | "copy" },
    Notebook,
  ];

  /** All pages of a project when notebookId is null, newest first. Otherwise in page order. */
  note_list: [{ workspaceId: string; notebookId: string | null }, Note[]];
  note_search: [{ workspaceId: string; notebookId: string | null; query: string }, Note[]];
  note_create: [
    {
      workspaceId: string;
      /** Null uses the notebook changed last, or makes one called "Notes". */
      notebookId: string | null;
      title: string;
      body: string;
      sources: PageSource[];
    },
    Note,
  ];
  /** `addSources` is saved together with the text that cites it. */
  note_update: [
    { workspaceId: string; id: string; title: string; body: string; addSources: PageSource[] },
    Note,
  ];
  note_remove_source: [{ workspaceId: string; id: string; sourceId: string }, Note];
  /** Null position puts it last. */
  note_move: [
    { workspaceId: string; id: string; notebookId: string; position: number | null },
    Note,
  ];
  note_delete: [{ workspaceId: string; id: string }, null];
  note_restore: [{ workspaceId: string; id: string }, Note];
  /** Writes one Markdown file per page into a folder the user picked. */
  note_export: [
    {
      workspaceId: string;
      notebookId: string | null;
      directory: string;
      sources: Writing["exportSources"];
    },
    number,
  ];

  /**
   * Reads a folder of Markdown files, or the zip that Notion exports. Both stay as they are.
   * `hide` keeps the new notebooks from AI. `again` brings a second copy of pages that are here.
   */
  note_import: [
    { workspaceId: string; directory: string; hide?: boolean; again?: boolean },
    Imported,
  ];
  /** Every page of a project, in the order of its notebook. */
  note_cards: [{ workspaceId: string }, PageCard[]];
  /** Links first, then pages that only have its name. */
  note_mentions: [{ workspaceId: string; id: string }, Mention[]];
  /** Null takes the value away. The text and its date stay as they are. */
  note_set_prop: [
    { workspaceId: string; id: string; fieldId: string; value: PropValue | null },
    Props,
  ];
  note_set_template: [{ workspaceId: string; id: string; template: boolean }, null];
  /** The page of a day. The title and text are for a day that has none yet. */
  note_daily: [{ workspaceId: string; day: string; title: string; body: string }, Note];
  notebook_set_fields: [{ workspaceId: string; id: string; fields: Field[] }, Notebook];
  notebook_set_arrangement: [
    { workspaceId: string; id: string; arrangement: Arrangement },
    Notebook,
  ];

  file_list: [{ workspaceId: string; path: string }, FileEntry[]];
  file_read: [{ workspaceId: string; path: string }, FileContent];
  /** Reads an allowlisted raster image inside the project as a data URL for preview. */
  file_read_image: [
    { workspaceId: string; path: string },
    { path: string; dataUrl: string; bytes: number },
  ];
  /** Fails with code "changed_on_disk" when baseHash is stale. */
  file_write: [
    { workspaceId: string; path: string; text: string; baseHash: string | null },
    FileContent,
  ];
  git_status: [{ workspaceId: string }, GitStatus];
  git_diff: [{ workspaceId: string; path: string | null }, string];

  /** Goes on with a terminal if one is running, or starts a fresh one where the thread works. */
  terminal_open: [
    {
      workspaceId: string;
      cols: number;
      rows: number;
      threadId?: string | null;
      id?: string | null;
      fresh?: boolean;
      title?: string | null;
      command?: string | null;
    },
    { id: string; text: string; at: number; title?: string; cwd?: string; servers?: string[] },
  ];
  terminal_write: [{ id: string; data: string }, null];
  terminal_resize: [{ id: string; cols: number; rows: number }, null];
  terminal_close: [{ id: string }, null];

  /** A run id shows that run's proposed files instead of the project's. */
  preview_start: [
    { workspaceId: string; command: string | null; runId: string | null; threadId?: string | null },
    string,
  ];
  preview_changed: [{ url: string }, boolean];
  preview_stop: [{ workspaceId: string }, null];

  /** Newest first. Helpers' threads are left out. */
  thread_list: [{ workspaceId: string }, ThreadSummary[]];
  /** Conversations in which all of these words were written. */
  thread_find: [{ query: string }, string[]];
  /** Temporary in the browsing workspace, saved everywhere else. */
  thread_create: [{ workspaceId: string; origin: Origin }, Thread];
  thread_open: [{ workspaceId: string; threadId: string }, ThreadContent];
  thread_rename: [{ threadId: string; title: string }, Thread];
  thread_save_draft: [{ threadId: string; draft: ThreadDraft }, null];
  /** Refused while something in it is running or waits for review. */
  thread_delete: [{ threadId: string }, null];
  /** Puts a temporary conversation into a project. */
  thread_move: [{ threadId: string; workspaceId: string }, Thread];

  /** `anew` when the person asks for it, and not what was known a moment ago. */
  agent_providers: [{ anew: boolean } | undefined, AgentProvider[]];
  provider_setup_start: [
    { provider: string; action: "install" | "login"; cols: number; rows: number },
    { sessionId: string; command: string },
  ];
  provider_setup_write: [{ sessionId: string; data: string }, null];
  provider_setup_resize: [{ sessionId: string; cols: number; rows: number }, null];
  provider_setup_cancel: [{ sessionId: string }, null];
  /** Brings the window of a sign-in to the front, or gives its page to the usual browser. */
  provider_setup_page: [{ sessionId: string; outside: boolean }, null];
  /** The fixed instructions Nagi sends with every message like this, for showing to the person. */
  run_rules: [
    {
      mode: RunMode;
      helpers: boolean;
      provider?: AgentProvider["id"];
      permission?: Permission | null;
    },
    string,
  ];
  /** Exactly what a run was sent, including its context and earlier messages. */
  run_prompt: [{ runId: string }, string];
  /** Works without a folder, Git or trust. Never has tools. */
  ask_start: [
    {
      threadId: string;
      provider: AgentProvider["id"];
      model: string | null;
      effort?: string | null;
      text: string;
      /** Exactly the text the person was shown. */
      prompt: string;
      context: ContextAttachment[];
      /** Ids of the earlier messages that are in `prompt`. */
      earlier: string[];
      target: NoteTarget | null;
    },
    string,
  ];
  agent_prompts: [
    {
      provider: AgentProvider["id"];
      kind: "research" | "build";
      words: string;
      earlier: string[];
      titles: string[];
    },
    { kind: "research" | "build"; title: string; prompt: string },
  ];
  agent_start: [
    {
      threadId: string;
      provider: AgentProvider["id"];
      model: string | null;
      effort?: string | null;
      fast?: boolean | null;
      text: string;
      prompt: string;
      context: ContextAttachment[];
      earlier: string[];
      current?: string;
      /** Carries on in the copy of a run whose changes were not decided yet. */
      continueRunId: string | null;
      helpers: boolean;
      /** Fewer helpers at once than the settings allow. */
      helpersAtOnce?: number | null;
      /** Null follows the settings. */
      permission?: Permission | null;
    },
    string,
  ];
  /** Hands a task to a helper by hand. Starts it and returns its thread. */
  agent_delegate: [
    {
      /** The conversation that gets the result. */
      threadId: string;
      title: string;
      task: string;
      provider: AgentProvider["id"];
      model: string | null;
      effort?: string | null;
      /** Puts this run's undecided changes into the helper's copy to start from. */
      shareRunId: string | null;
    },
    Thread,
  ];
  /** Stopping a lead also stops its helpers. */
  agent_cancel: [{ runId: string }, null];
  /** With a no, `said` is what to do instead. */
  agent_respond: [{ runId: string; requestId: string; allow: boolean; said?: string }, null];
  /** For a build at work and its helpers. "auto" also allows what already waits. */
  agent_permission: [{ runId: string; permission: Permission }, null];
  /** Everything that waits for a yes or no, in every project. */
  agent_questions: [undefined, OpenQuestion[]];
  agent_proposal: [{ runId: string }, AgentProposal];
  agent_accept: [{ runId: string; paths: string[] }, null];
  agent_reject: [{ runId: string }, null];
  /** Records what the person did with a reply meant for a note. */
  run_set_outcome: [{ runId: string; outcome: NoteTarget["outcome"] }, null];
}

/** A row of the menu WebView2 would have drawn. */
export interface NativeMenuItem {
  id: number;
  /** WebView2's own name for it, the same in every language. */
  name: string;
  label: string;
  shortcut: string;
  kind: "command" | "separator" | "submenu" | "checkbox" | "radio";
  enabled: boolean;
  checked: boolean;
  children: NativeMenuItem[];
}

/** A right click that waits for Nagi to draw its menu. Answered with `menu_done`. */
export interface NativeMenu {
  token: number;
  /** The tab or app whose page was clicked. Null for the interface itself. */
  page: string | null;
  items: NativeMenuItem[];
  /** Where, counted from the corner of the clicked webview. */
  x: number;
  y: number;
  editable: boolean;
  selection: string;
  link: string | null;
  /** A picture of the page, since a menu cannot lie over the page itself. */
  still: string | null;
}

/** Events emitted only to the trusted UI webview. */
export interface Events
  extends AppEvents,
    TaskEvents,
    ResearchEvents,
    ThreadEvents,
    BuildEvents,
    T3Events,
    NewTabEvents,
    SystemEvents,
    UpdateEvents,
    PageToolEvents,
    WindowEvents,
    DictationEvents {
  /** The window is closing. Save, then call app_quit or app_stay within four seconds. */
  "app:closing": null;
  "menu:open": NativeMenu;
  "browser:tab": TabRuntime;
  /** The user chose "Keep in Notebook" from a page's context menu. */
  "browser:capture": SelectionCapture;
  /** Chosen from a page's context menu. */
  "browser:action": { tabId: string; action: "ask" | "explain" | "summarize" };
  /** An app shortcut pressed while a page had keyboard focus, e.g. "ctrl+l". */
  "browser:shortcut": { tabId: string; combo: string };
  /** A page opens a tab, `behind` when the click asked for one that stays in the background. */
  "browser:popup": { tabId: string; url: string; behind?: boolean };
  /** A page wants to open another program. Null when none on this computer opens such links. */
  /** Said again every few seconds for as long as the page does not answer. */
  "browser:hangs": { tabId: string };
  "browser:outside": { tabId: string; from: string; scheme: string; program: string | null };
  /** The page asked to close its own tab, such as SmartScreen's "Close page" button. */
  "browser:close": { tabId: string };
  /** `at` counts everything the terminal has written, up to the end of this. */
  "terminal:data": { id: string; data: string; at: number };
  /** Another window goes on with this terminal. */
  "terminal:taken": { id: string };
  "terminal:exit": { id: string; code: number | null };
  "agent:event": AgentEvent;
  "provider-setup:data": { sessionId: string; data: string };
  /** The sign-in page is there: `shown` in a window of its own. With `code` it gives a code. */
  "provider-setup:page": { sessionId: string; shown: boolean; code: boolean };
  /** `closed` when the person closed the window. `said` is the end of what the program wrote. */
  "provider-setup:exit": {
    sessionId: string;
    code: number | null;
    ok: boolean;
    closed: boolean;
    said: string;
  };
  /** An agent that builds in this project wants something looked up. */
  /** An assistant was signed in or out since the last look, or has other models. */
  "agent:providers": null;
  "research:asked": { id: string; workspaceId: string; question: string };
  /** A run or helper was added, or a review was decided. Load the thread again. */
  "thread:changed": { workspaceId: string; threadId: string };
  "file:changed": { workspaceId: string; path: string };
}
