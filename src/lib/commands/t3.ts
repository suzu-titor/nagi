/**
 * Build: the open source T3 Code, which Nagi's core runs as a local service and shows in a view
 * of its own. Command name -> [arguments, result], as in `../contracts.ts`.
 */
import type { Bounds } from "../contracts";

/** "off" until Build or an agent needs it. After "failed", asking again tries again. */
export interface T3Status {
  state: "off" | "starting" | "ready" | "failed";
  /** What happened and what to do, for "failed". */
  message: string | null;
}

export type T3ThreadState =
  | "idle"
  | "working"
  /** It asks whether it may do something. */
  | "permission"
  /** It asks something it needs to know. */
  | "question"
  | "failed"
  | "done";

export interface T3Thread {
  id: string;
  /** The project of Nagi. Null when it has none, or one that Nagi no longer has. */
  workspaceId: string | null;
  title: string;
  state: T3ThreadState;
  /** Something came that the person has not looked at. */
  unread: boolean;
  settled: boolean;
  createdAt: number;
  updatedAt: number;
}

/** A file that goes with the first message. Give its words, or its bytes as base64. */
export type T3Attachment = { name: string; mime: string } & ({ text: string } | { data: string });

export interface T3Model {
  /** "claudeAgent", "codex", "antigravity", "cursor" and so on. */
  provider: string;
  model: string;
}

export interface T3Start {
  workspaceId: string;
  /** Null has one written from the message. */
  title: string | null;
  message: string;
  attachments: T3Attachment[];
  /** Null takes what the person uses for new conversations. */
  model: T3Model | null;
  /**
   * What it may do without asking. Null takes what the person set for new conversations. Use
   * "ask" for a message that carries words from the web.
   */
  permissions: "ask" | "edits" | "full" | null;
  /** The project's own folder, or a worktree on a branch of its own. Null takes the person's. */
  place: "project" | "worktree" | null;
}

/** What a new conversation has in its message box, unsent. */
export interface T3Draft {
  message: string;
  attachments: T3Attachment[];
}

export interface T3Commands {
  t3_status: [undefined, T3Status];
  /** Starts it if need be and comes back once it answers. */
  t3_ensure: [undefined, T3Status];
  /** Has the project there, trusted and under its name. The id is the same in both. */
  t3_project: [{ workspaceId: string }, string];
  /** Sends the message in a new conversation. Returns its id. */
  t3_start: [T3Start, string];
  t3_threads: [undefined, T3Thread[]];
  /** Where the view goes: a conversation, a new one in a project, or where it was. */
  t3_go: [{ threadId?: string; workspaceId?: string; draft?: T3Draft }, null];
  t3_show: [{ bounds: Bounds; under: boolean }, boolean];
  t3_bounds: [{ bounds: Bounds }, null];
  t3_hide: [undefined, null];
  t3_snapshot: [undefined, string | null];
  t3_reload: [undefined, null];
  t3_focus: [undefined, null];
}

export interface T3Events {
  "t3:status": T3Status;
  "t3:threads": T3Thread[];
  /** The view has drawn, or has gone. */
  "t3:view": { ready: boolean };
}
