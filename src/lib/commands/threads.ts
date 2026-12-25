/**
 * Pinning, settling and archiving conversations. Command name -> [arguments, result],
 * as in `../contracts.ts`, which includes these.
 */
import type { ThreadSummary } from "../contracts";

/** What a person can mark a conversation with. "restore" undoes both settling and archiving. */
export type ThreadMark = "pin" | "unpin" | "settle" | "archive" | "restore" | "seen" | "unread";

/** How a project looks in the list of all conversations. */
export interface ProjectLook {
  workspaceId: string;
  /** The branch its folder is on now, or null without one. */
  branch: string | null;
  /** The chosen picture as a `data:` address. */
  logo: string | null;
  folded: boolean;
}

export interface ThreadCommands {
  /** Every project with a folder and its conversations, settled and archived ones included. */
  rail_load: [undefined, { projects: ProjectLook[]; threads: ThreadSummary[] }];
  /** Settling and archiving are refused while something runs or waits for a decision. */
  thread_mark: [{ threadId: string; mark: ThreadMark }, null];
  project_fold: [{ workspaceId: string; folded: boolean }, null];
  /** A small PNG in base64. Null goes back to letters. */
  project_set_logo: [{ workspaceId: string; png: string | null }, null];
}

// biome-ignore lint/suspicious/noEmptyInterface: marks arrive as `thread:changed`
export interface ThreadEvents {}
