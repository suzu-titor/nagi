/**
 * What Build needs beyond a message and its reply: where an agent works, steps that can be
 * opened, messages that wait, questions with answers to choose from, Git, files, terminals
 * and scripts. Command name -> [arguments, result], as in `../contracts.ts`, which
 * includes these.
 */
import type { ContextAttachment, RunMode, Thread } from "../contracts";

/**
 * Where the builds of a conversation work. "project" is the opened folder itself. A
 * "worktree" is a folder of its own on a branch, which stays. A "copy" is Nagi's own,
 * whose changes wait to be added to the project. Only trusted projects build anywhere.
 */
export type WorkPlace =
  | { kind: "project" }
  | {
      kind: "worktree";
      /** Null lets Nagi name the branch. */
      branch: string | null;
      /** What the branch starts from. Null is what the project is on. */
      base: string | null;
      /** Null until it has been made. */
      path: string | null;
    }
  | { kind: "copy" };

export interface FileChange {
  path: string;
  added: number;
  removed: number;
}

/**
 * One thing an agent did. It is sent again with the same `id` as it goes on, and then takes
 * the place of what was there. Text is cut by the core, which says so in `cut`.
 */
export interface BuildStep {
  kind: "step";
  id: string;
  /** The step of a provider's own subagent this one belongs to. */
  parent: string | null;
  what: "command" | "read" | "search" | "edit" | "web" | "tool" | "agent" | "thinking";
  /** The tool as the provider calls it. */
  name: string;
  /** The command, the file, the words looked for: what a single line shows. */
  detail: string;
  state: "running" | "done" | "failed";
  output: string | null;
  cut: boolean;
  exitCode: number | null;
  files: FileChange[];
  startedAt: number;
  endedAt: number | null;
}

/** The agent's own list of what is left to do. A newer one takes its place. */
export interface BuildTasks {
  kind: "tasks";
  items: { text: string; state: "open" | "doing" | "done" }[];
}

/** A plan that waits for the person. Going on with it is an ordinary next message. */
export interface BuildPlan {
  kind: "plan";
  text: string;
}

/** The provider made the conversation shorter for itself. */
export interface BuildCompacted {
  kind: "compacted";
  before: number | null;
  after: number | null;
}

export type BuildItem = BuildStep | BuildTasks | BuildPlan | BuildCompacted;

export interface AskedChoice {
  id: string;
  /** A word or two above the question. */
  title: string;
  text: string;
  options: { label: string; note: string }[];
  /** Several options may be chosen. */
  many: boolean;
}

/** Questions of an agent that waits for the answers. */
export interface AskedChoices {
  requestId: string;
  questions: AskedChoice[];
}

export interface RunTokens {
  input: number;
  output: number;
  cached: number;
  /** How full the provider's memory of the conversation is, when it says so. */
  context: number | null;
  contextLimit: number | null;
}

/** Sent as `agent:event` with the fields every event has. */
export type BuildEvent =
  | { kind: "item"; item: BuildItem }
  | { kind: "choices"; asked: AskedChoices }
  | { kind: "chosen"; requestId: string }
  | { kind: "tokens"; tokens: RunTokens };

/** What only a build has, on `AgentRun`. */
export interface BuildRun {
  place: WorkPlace;
  /** The folder's files were kept as they were before this message, so it can be taken back. */
  checkpoint: boolean;
  choices: AskedChoices | null;
  tokens: RunTokens | null;
  /** Files changed by this message. Null until it ended, or when that can't be known. */
  changed: FileChange[] | null;
}

/** A message that waits in the core until the one before it has ended. It outlives a restart. */
export interface WaitingMessage {
  id: string;
  threadId: string;
  text: string;
  context: ContextAttachment[];
  mode: RunMode;
  queuedAt: number;
}

/** Whether what waits goes out by itself. Stopping a build holds it back. */
export interface MessageQueue {
  held: boolean;
  messages: WaitingMessage[];
}

/** Which changes to show. */
export type DiffSource =
  | { kind: "uncommitted" }
  | { kind: "run"; runId: string }
  /** Everything since the branch left its base. */
  | { kind: "base"; base: string | null }
  | { kind: "commit"; hash: string };

export interface Branch {
  name: string;
  current: boolean;
  /** Only on the server so far, such as "origin/fix". */
  remote: boolean;
  /** The worktree that has it checked out, if another folder does. */
  usedIn: string | null;
  at: number;
}

export interface Commit {
  hash: string;
  subject: string;
  author: string;
  at: number;
}

export interface PullRequest {
  number: number;
  title: string;
  url: string;
  state: "open" | "draft" | "merged" | "closed";
  checks: { passed: number; failed: number; running: number };
}

/** The state of the folder a conversation works in. */
export interface WorkState {
  path: string;
  /** Null when no branch is checked out. */
  branch: string | null;
  base: string | null;
  added: number;
  removed: number;
  files: number;
  /** Commits that the server doesn't have, and that this folder doesn't have. */
  ahead: number;
  behind: number;
  remote: string | null;
  pullRequest: PullRequest | null;
  /** Null when `gh` is there and signed in. Otherwise says what is missing. */
  pullRequestsReason: string | null;
}

export interface Worktree {
  path: string;
  branch: string | null;
  threads: { id: string; title: string }[];
  /** Changes that are not committed, or commits nobody else has. It is never removed then. */
  unsaved: boolean;
  bytes: number | null;
}

export interface FoundLine {
  path: string;
  line: number;
  text: string;
}

export interface TerminalInfo {
  id: string;
  title: string;
  cwd: string;
  running: boolean;
  /** Local loopback URLs printed by servers in this terminal. */
  servers?: string[];
}

/** A command of the project that stands ready as a button. */
export interface ProjectScript {
  id: string;
  name: string;
  command: string;
  /** Runs by itself in every new worktree. */
  onWorktree: boolean;
  /** Opened in the Browser tool once it answers. */
  url: string | null;
  /** True when loaded from the repository's shared `nagi.json`. */
  shared?: boolean;
}

export interface BuildCommands {
  /** Keeps a pasted, dropped or chosen file for a message. `data` is base64. */
  upload_keep: [{ name: string; type: string; data: string }, { id: string; bytes: number }];
  /** As a `data:` address, to look at. */
  upload_show: [{ id: string }, string];
  /** Before the first message only; afterwards the place is settled. Null follows the settings. */
  thread_set_place: [{ threadId: string; place: WorkPlace | null }, Thread];

  /** Waits behind what runs. With nothing running it starts at once. */
  queue_add: [
    { threadId: string; text: string; context: ContextAttachment[]; mode: RunMode },
    MessageQueue,
  ];
  queue_list: [{ threadId: string }, MessageQueue];
  queue_edit: [{ id: string; text: string; context: ContextAttachment[] }, MessageQueue];
  queue_remove: [{ id: string }, MessageQueue];
  /** Ends what runs and sends this one next. */
  queue_send_now: [{ id: string }, MessageQueue];
  queue_hold: [{ threadId: string; held: boolean }, MessageQueue];
  /** Says something to a build while it works. Refused when the provider can't listen. */
  run_steer: [{ runId: string; text: string; context: ContextAttachment[] }, null];
  /** By question id: the labels chosen, or the person's own words. */
  run_choose: [{ runId: string; requestId: string; answers: Record<string, string[]> }, null];
  /**
   * Back to before this message: it and what came after leave the conversation and its text
   * returns. `files` also puts the folder back, which is refused while something else works there.
   */
  thread_rewind: [
    { runId: string; files: boolean },
    { text: string; context: ContextAttachment[] },
  ];
  /** A new conversation with everything up to and including this message. */
  thread_fork: [{ runId: string }, Thread];
  thread_retitle: [{ threadId: string }, Thread];

  work_state: [{ threadId: string }, WorkState];
  work_diff: [
    { threadId: string; source: DiffSource; ignoreSpace: boolean },
    { files: FileChange[]; diff: string; cut: boolean },
  ];
  git_branches: [{ workspaceId: string; threadId: string | null }, Branch[]];
  /** Refused while something works in the folder or changes would be lost. */
  git_switch: [
    { workspaceId: string; threadId: string | null; branch: string; create: boolean },
    null,
  ];
  git_log: [{ threadId: string; limit: number }, Commit[]];
  /** A message for the changes, written by the provider's quickest model. */
  git_write_message: [{ threadId: string; paths: string[] | null }, string];
  /** Null commits everything. The project's own hooks run, and what they say comes back. */
  git_commit: [
    { threadId: string; message: string; paths: string[] | null },
    { hash: string; said: string },
  ];
  git_push: [{ threadId: string }, string];
  /** Only when it can be done without a merge. */
  git_pull: [{ threadId: string }, string];
  git_create_pull_request: [
    { threadId: string; title: string; body: string; base: string | null; draft: boolean },
    PullRequest,
  ];
  worktree_list: [{ workspaceId: string }, Worktree[]];
  worktree_remove: [{ workspaceId: string; path: string }, null];

  /** Files of the folder a conversation works in, best match first. */
  files_find: [{ workspaceId: string; threadId: string | null; query: string }, string[]];
  files_search: [
    { workspaceId: string; threadId: string | null; query: string },
    { lines: FoundLine[]; cut: boolean },
  ];
  file_create: [{ workspaceId: string; path: string; folder: boolean }, null];
  file_rename: [{ workspaceId: string; path: string; to: string }, null];
  /** Goes to the Recycle Bin. */
  file_delete: [{ workspaceId: string; path: string }, null];
  /** Opens the folder a conversation works in, or a file of it, in another program. */
  work_open_in: [
    { threadId: string; app: string; path: string | null; workspaceId?: string | null },
    null,
  ];
  work_apps: [undefined, { id: string; name: string }[]];

  /** Gives the terminals of a new conversation to it, now that it is one. */
  terminal_adopt: [{ workspaceId: string; threadId: string }, null];
  /** Without a conversation, those that belong to none yet. */
  terminal_list: [{ workspaceId: string; threadId: string | null }, TerminalInfo[]];

  script_list: [{ workspaceId: string }, ProjectScript[]];
  script_save: [{ workspaceId: string; scripts: ProjectScript[] }, ProjectScript[]];
}

export interface BuildEvents {
  "queue:changed": { threadId: string };
  /** Something changed in the folder a conversation works in: files, branch or commits. */
  "work:changed": { workspaceId: string; path: string };
  /** A local dev server printed its address in a Build terminal. */
  "terminal:server": { id: string; workspaceId: string; threadId: string | null; url: string };
}
