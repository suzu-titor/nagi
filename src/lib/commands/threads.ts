/**
 * Pinning, snoozing, ordering, settling and archiving conversations, plus project
 * looks and creation. Command name -> [arguments, result], as in `../contracts.ts`,
 * which includes these.
 */
import type { Origin, Permission, Thread, ThreadSummary, Workspace } from "../contracts";

/** What a person can mark a conversation with. "restore" undoes both settling and archiving. */
export type ThreadMark = "pin" | "unpin" | "settle" | "archive" | "restore" | "seen" | "unread";

export type ProjectPlaceDefault = "project" | "worktree" | "copy";

export interface ProjectDefaults {
  defaultPlace: ProjectPlaceDefault | null;
  defaultProvider: string | null;
  defaultModel: string | null;
  defaultPermission: Permission | null;
}

export interface ThreadGroup {
  id: string;
  name: string;
  icon: string;
  collapsed: boolean;
  sortOrder: number;
}

export interface GithubRepo {
  nameWithOwner: string;
  url: string;
  description: string | null;
  isPrivate: boolean;
}

/** How a project looks in the list of all conversations. */
export interface ProjectLook {
  workspaceId: string;
  /** The branch its folder is on now, or null without one. */
  branch: string | null;
  /** The chosen picture as a `data:` address. */
  logo: string | null;
  /** Optional icon (`icon:name`) or emoji (`emoji:...`) when no picture is set. */
  icon?: string | null;
  folded: boolean;
  defaultPlace?: ProjectPlaceDefault | null;
  defaultProvider?: string | null;
  defaultModel?: string | null;
  defaultPermission?: Permission | null;
}

export interface ThreadCommands {
  /** Every project with a folder and its conversations, settled and archived ones included. */
  rail_load: [
    undefined,
    { projects: ProjectLook[]; threads: ThreadSummary[]; groups?: ThreadGroup[] },
  ];
  /** Settling and archiving are refused while something runs or waits for a decision. */
  thread_mark: [{ threadId: string; mark: ThreadMark }, null];
  /** Snoozes until `until` (epoch ms, or -1 indefinitely). Null wakes it now. */
  thread_snooze: [{ threadId: string; until: number | null }, null];
  /** Saves manual order within a section and optionally pins or unpins one conversation. */
  thread_reorder: [
    { threadIds: string[]; pin?: { threadId: string; pinned: boolean } | null },
    null,
  ];
  /** Turns automatic settling on or off for one conversation. */
  thread_set_auto_settle: [{ threadId: string; enabled: boolean }, null];
  /** Null takes back the filing of a conversation from before origins. */
  thread_set_origin: [{ threadId: string; origin: Origin | null }, Thread];
  /**
   * A new conversation with the messages that have ended. Nothing runs or is sent. Null
   * keeps it in the same project.
   */
  thread_copy: [{ threadId: string; origin: Origin; workspaceId: string | null }, Thread];
  project_fold: [{ workspaceId: string; folded: boolean }, null];
  /** A small PNG in base64. Null goes back to letters. */
  project_set_logo: [{ workspaceId: string; png: string | null }, null];
  /** Sets a project icon (`icon:name`) or emoji (`emoji:...`), or null for letters. */
  project_set_icon: [{ workspaceId: string; icon: string | null }, null];
  project_set_settings: [{ workspaceId: string; defaults: ProjectDefaults }, null];
  /** Creates a new folder, runs `git init`, writes README.md, and makes the first commit. */
  project_create: [{ parentPath: string; name: string }, Workspace];
  /** Makes a project in Nagi's own folder, with a free name like this one. */
  project_new: [{ name: string }, Workspace];
  /** Clones an https or ssh repository in the background without trusting or running hooks. */
  project_clone: [{ url: string; parentPath: string; name?: string | null }, Workspace];
  /** Lists signed-in GitHub repositories via `gh`, when installed. */
  github_repos: [{ query?: string | null }, GithubRepo[]];
  thread_group_create: [{ name: string; icon: string }, ThreadGroup];
  thread_group_update: [
    { groupId: string; name?: string | null; icon?: string | null; collapsed?: boolean | null },
    ThreadGroup,
  ];
  thread_group_delete: [{ groupId: string }, null];
  thread_set_group: [{ threadId: string; groupId: string | null }, null];
}

// biome-ignore lint/suspicious/noEmptyInterface: marks arrive as `thread:changed`
export interface ThreadEvents {}
