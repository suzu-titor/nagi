import type { AgentProvider, AgentRunState, Permission } from "../contracts";
import type { WorkPlace } from "./build";

/** When a task comes round. The time of day is as in "09:30", and 0 is Sunday. */
export type TaskWhen =
  | { kind: "once"; at: number }
  | { kind: "days"; time: string; days: number[] }
  | { kind: "every"; minutes: number };

/** What the person writes down about a task. */
export interface TaskPlan {
  /** Null makes a new one. */
  id: string | null;
  workspaceId: string;
  /** Empty takes the first line of the text. */
  title: string;
  text: string;
  provider: AgentProvider["id"];
  model: string | null;
  effort: string | null;
  /** Null leaves it to the assistant's own set-up. */
  fast: boolean | null;
  /** Null follows the settings, as for a build started by hand. */
  permission: Permission | null;
  place: WorkPlace | null;
  when: TaskWhen;
  /** Goes on in one conversation instead of making a new one each time. */
  sameThread: boolean;
}

/** A build that starts by itself at its time, while Nagi is open. */
export interface ScheduledTask extends TaskPlan {
  id: string;
  paused: boolean;
  nextAt: number | null;
  /** A time that passed while Nagi was closed, until the person decides about it. */
  missedAt: number | null;
  /** The provider's limit is used up until then. */
  waitsUntil: number | null;
  last: {
    at: number;
    /** "gone" when its message was taken back or its conversation deleted. */
    state: AgentRunState | "gone";
    message: string | null;
    threadId: string | null;
  } | null;
}

export interface TaskCommands {
  task_list: [undefined, ScheduledTask[]];
  task_save: [{ plan: TaskPlan }, ScheduledTask];
  task_pause: [{ id: string; paused: boolean }, ScheduledTask];
  /** Starts it now. Its next time stays. */
  task_run: [{ id: string }, ScheduledTask];
  /** Lets a missed time go. */
  task_skip: [{ id: string }, ScheduledTask];
  /** Its conversations stay. */
  task_delete: [{ id: string }, null];
}
export interface TaskEvents {
  "tasks:changed": null;
}
