/** Conversations that belong to another one. Command name -> [arguments, result]. */
import type { AgentProvider, AgentRunState, Thread } from "../contracts";
import type { FileChange } from "./build";

/** What one of several models made of the same task. */
export interface JobResult {
  thread: Thread;
  /** Its newest message, and how that one is. Null before it has begun. */
  runId: string | null;
  provider: AgentProvider["id"] | null;
  model: string | null;
  state: AgentRunState | null;
  message: string | null;
  /** The last thing it said. */
  said: string | null;
  startedAt: number | null;
  endedAt: number | null;
  /** Everything since it began. */
  files: FileChange[];
  diff: string;
  cut: boolean;
}

export interface BesideCommands {
  /** The side chats of a conversation, the newest first. */
  side_list: [{ threadId: string }, Thread[]];
  /** A side chat without a message yet: a new one, or one that was never used. */
  side_create: [{ threadId: string }, Thread];

  /**
   * Makes `more` new conversations for the same task and ties them to this one. Each works in
   * a worktree of its own. Gives all of them, this one first.
   */
  job_begin: [{ threadId: string; more: number }, Thread[]];
  job_results: [{ threadId: string }, JobResult[]];
  /**
   * Goes on with this one. With `tidy` the others are archived and their folders removed, and
   * what they changed stays on their branches. `stayed` says why a folder is still there.
   */
  job_choose: [{ threadId: string; tidy: boolean }, { stayed: string[] }];
}
