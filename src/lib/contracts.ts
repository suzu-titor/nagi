/**
 * Shared contract between the UI and the native core. Every Rust struct that
 * crosses IPC serialises as camelCase and must match these shapes.
 * Change this file only through the integration owner (docs/ARCHITECTURE.md).
 */
export type Layout = "browse" | "research" | "build";
/** What a document pane shows in Build. */
export type DocumentView = "browser" | "editor" | "preview";
export type RightPanel = "notebook" | "agent" | "review" | null;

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
  right: number;
  rightPanel: RightPanel;
  bottom: number;
  bottomOpen: boolean;
  /** Fraction of the document area given to the first pane, 0.2 to 0.8. */
  split: number;
}

export interface SessionState {
  version: 1;
  layout: Layout;
  activeTabId: string | null;
  /** Second document pane, when split. */
  splitTabId: string | null;
  openNoteId: string | null;
  openFiles: string[];
  activeFile: string | null;
  previewUrl: string | null;
  /** Unsent composer text and attachments. Never sent automatically. */
  composer: {
    text: string;
    attachments: ContextAttachment[];
    /** The run whose exchange was taken off the next request. */
    detachedRunId: string | null;
  };
  /** Unsaved editor buffers keyed by project-relative path. */
  drafts: Record<string, { text: string; baseHash: string }>;
  /** Build's document area. `side` is the second half when split. */
  buildView: { main: DocumentView; side: DocumentView | null };
  panels: Record<Layout, PanelState>;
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
  error: { code: string; message: string } | null;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NoteSource {
  /** Credentials, known secret parameters and fragments removed. */
  url: string;
  title: string;
  capturedAt: number;
}

export interface Note {
  id: string;
  workspaceId: string;
  title: string;
  body: string;
  source: NoteSource | null;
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

/** Exactly what will be sent to an agent. Content is snapshotted when attached. */
export type ContextAttachment =
  | { kind: "note"; id: string; title: string; content: string; source: NoteSource | null }
  | { kind: "file"; id: string; title: string; path: string; content: string }
  | { kind: "selection"; id: string; title: string; content: string; source: NoteSource }
  /** The previous request and reply. `id` is the run. */
  | { kind: "exchange"; id: string; title: string; content: string };

export interface Bookmark {
  id: string;
  workspaceId: string | null;
  url: string;
  title: string;
  createdAt: number;
}

export interface Shortcut {
  id: string;
  url: string;
  title: string;
}

export interface Settings {
  theme: "system" | "light" | "dark";
  greeting: "sky" | "plain";
  reduceTransparency: boolean;
  showClock: boolean;
  searchUrl: string;
  shortcuts: Shortcut[];
  pinnedSites: Shortcut[];
  /** Minutes before a background tab is suspended. 0 disables. */
  suspendAfterMinutes: number;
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

export interface AgentProvider {
  id: "claude" | "codex";
  name: string;
  available: boolean;
  version: string | null;
  /** Plain-language reason when unavailable. */
  reason: string | null;
}

export type AgentRunState = "running" | "waiting" | "done" | "failed" | "cancelled";

export type AgentEvent = {
  runId: string;
  at: number;
} /** `review` comes with the last event, once the changes are known. */ & (
  | {
      kind: "state";
      state: AgentRunState;
      message: string | null;
      review?: AgentRun["review"];
    }
  /** `seq` counts text and tool items from 1. */
  | { kind: "text"; seq: number; text: string }
  | { kind: "tool"; seq: number; name: string; detail: string }
  | { kind: "approval"; requestId: string; name: string; detail: string }
);

export type AgentItem =
  { kind: "text"; text: string } | { kind: "tool"; name: string; detail: string };

export interface AgentQuestion {
  requestId: string;
  name: string;
  detail: string;
}

/** One request and its answer. Saved, and never run again after a restart. */
export interface AgentRun {
  id: string;
  workspaceId: string;
  provider: AgentProvider["id"];
  prompt: string;
  state: AgentRunState;
  message: string | null;
  transcript: AgentItem[];
  /** Permission requests still waiting for an answer. */
  questions: AgentQuestion[];
  /** The last item `transcript` already includes, while the run is active. */
  seq: number;
  /** "open" means changes are waiting for a decision. */
  review: "open" | "none" | "accepted" | "rejected";
  startedAt: number;
}

export interface AgentProposal {
  runId: string;
  files: GitFile[];
  diff: string;
}

export interface AppErrorShape {
  code: string;
  message: string;
}

/** Command name -> [arguments, result]. */
export interface Commands {
  app_ready: [undefined, null];
  /** Matches the title bar and pages to the interface. Colours are 0xRRGGBB. */
  app_appearance: [{ dark: boolean; bar: number; ink: number }, null];
  /** Closes Nagi. Call only after everything is saved. */
  app_quit: [undefined, null];
  workspace_list: [undefined, Workspace[]];
  workspace_open_folder: [{ path: string }, Workspace];
  workspace_create_sample: [undefined, Workspace];
  workspace_touch: [{ id: string }, Workspace];
  workspace_set_trusted: [{ id: string; trusted: boolean }, Workspace];
  workspace_forget: [{ id: string }, null];
  session_load: [{ workspaceId: string }, SessionState | null];
  session_save: [{ workspaceId: string; state: SessionState }, null];
  settings_load: [undefined, Settings];
  /** A message to show if saved data had to be repaired at startup. */
  storage_recovery: [undefined, string | null];
  settings_save: [{ settings: Settings }, null];

  tab_list: [{ workspaceId: string }, Tab[]];
  /** Preview tabs are left out of tab_list and are never reopened. */
  tab_create: [{ workspaceId: string; url: string; preview?: boolean }, Tab];
  tab_close: [{ id: string }, null];
  tab_reopen: [{ workspaceId: string }, Tab | null];
  tab_set_pinned: [{ id: string; pinned: boolean }, null];
  tab_reorder: [{ workspaceId: string; ids: string[] }, null];
  bookmark_list: [{ workspaceId: string | null }, Bookmark[]];
  bookmark_add: [{ workspaceId: string | null; url: string; title: string }, Bookmark];
  bookmark_remove: [{ id: string }, null];

  /** Creates the native surface if needed, positions and shows it. */
  browser_show: [{ id: string; bounds: Bounds }, null];
  browser_set_bounds: [{ id: string; bounds: Bounds }, null];
  browser_hide: [{ id: string }, null];
  /** Hides every native surface, for example when switching workspace. */
  browser_hide_all: [undefined, null];
  /** PNG data URL shown in place of a surface while an overlay covers it. */
  browser_snapshot: [{ id: string }, string | null];
  browser_navigate: [{ id: string; url: string }, null];
  browser_back: [{ id: string }, null];
  browser_forward: [{ id: string }, null];
  browser_reload: [{ id: string }, null];
  browser_stop: [{ id: string }, null];
  browser_focus: [{ id: string }, null];
  /** Returns keyboard focus to the trusted UI. */
  browser_focus_ui: [undefined, null];
  browser_capture_selection: [{ id: string }, SelectionCapture | null];

  note_list: [{ workspaceId: string }, Note[]];
  note_search: [{ workspaceId: string; query: string }, Note[]];
  note_create: [
    { workspaceId: string; title: string; body: string; source: NoteSource | null },
    Note,
  ];
  note_update: [{ workspaceId: string; id: string; title: string; body: string }, Note];
  note_delete: [{ workspaceId: string; id: string }, null];
  note_restore: [{ workspaceId: string; id: string }, Note];
  /** Writes one Markdown file per note into a folder the user picked. */
  note_export: [{ workspaceId: string; directory: string }, number];

  file_list: [{ workspaceId: string; path: string }, FileEntry[]];
  file_read: [{ workspaceId: string; path: string }, FileContent];
  /** Fails with code "changed_on_disk" when baseHash is stale. */
  file_write: [
    { workspaceId: string; path: string; text: string; baseHash: string | null },
    FileContent,
  ];
  git_status: [{ workspaceId: string }, GitStatus];
  git_diff: [{ workspaceId: string; path: string | null }, string];

  terminal_open: [{ workspaceId: string; cols: number; rows: number }, string];
  terminal_write: [{ id: string; data: string }, null];
  terminal_resize: [{ id: string; cols: number; rows: number }, null];
  terminal_close: [{ id: string }, null];

  preview_start: [{ workspaceId: string; command: string | null }, string];
  preview_stop: [{ workspaceId: string }, null];

  agent_providers: [undefined, AgentProvider[]];
  agent_start: [
    {
      workspaceId: string;
      provider: AgentProvider["id"];
      /** Exactly the text the person was shown, from `buildPrompt`. */
      prompt: string;
    },
    string,
  ];
  agent_runs: [{ workspaceId: string }, AgentRun[]];
  agent_cancel: [{ runId: string }, null];
  agent_respond: [{ runId: string; requestId: string; allow: boolean }, null];
  agent_proposal: [{ runId: string }, AgentProposal];
  agent_accept: [{ runId: string; paths: string[] }, null];
  agent_reject: [{ runId: string }, null];
}

/** Events emitted only to the trusted UI webview. */
export interface Events {
  /** The window is closing. Save, then call app_quit within four seconds. */
  "app:closing": null;
  "browser:tab": TabRuntime;
  /** The user chose "Keep in Notebook" from a page's context menu. */
  "browser:capture": SelectionCapture;
  /** An app shortcut pressed while a page had keyboard focus, e.g. "ctrl+l". */
  "browser:shortcut": { tabId: string; combo: string };
  "browser:popup": { tabId: string; url: string };
  "terminal:data": { id: string; data: string };
  "terminal:exit": { id: string; code: number | null };
  "agent:event": AgentEvent;
  "file:changed": { workspaceId: string; path: string };
}
