import type { AgentProvider } from "../contracts";

/** A tool server for Nagi's builds. Of its variables or headers only the names are told. */
export interface ToolServer {
  id: string;
  name: string;
  /** One of the two is there. */
  command: string | null;
  url: string | null;
  args: string[];
  names: string[];
  /** Whether projects have it that say nothing else. */
  everywhere: boolean;
  /** The projects that say something else. */
  projects: Record<string, boolean>;
}
export interface ToolPlan {
  /** Null makes a new one. */
  id: string | null;
  name: string;
  command: string | null;
  url: string | null;
  args: string[];
  /** Variables of a command, or headers of an address. Null keeps the value there is. */
  values: { name: string; value: string | null }[];
  /** Gives a new one to this project alone. */
  onlyIn: string | null;
}

export interface FoundServer {
  name: string;
  /** The program, or the host of an address. */
  runs: string;
  source: string;
  on: boolean;
}
export interface Skill {
  name: string;
  note: string;
  source: string;
}
/** What an agent already has in the person's own set-up. Nagi only reads it. */
export interface FoundTools {
  provider: AgentProvider["id"];
  servers: FoundServer[];
  skills: Skill[];
  /** Its own commands, typed with "/". `takes` says what can follow. */
  commands: { name: string; note: string; takes: string }[];
  tellsSkills: boolean;
  problem: string | null;
  readAt: number;
}

export interface ToolCommands {
  tools_list: [undefined, ToolServer[]];
  tools_save: [{ plan: ToolPlan }, ToolServer];
  /** In one project, or without one everywhere. */
  tools_use: [{ id: string; workspaceId: string | null; on: boolean }, ToolServer];
  tools_remove: [{ id: string }, null];
  /** Starts it as a build would, and gives the names of its tools. */
  tools_test: [{ id: string; workspaceId: string | null }, string[]];
  /** Of one provider, or of all that are installed. Known for a few minutes unless `again`. */
  tools_found: [
    { workspaceId: string | null; provider: AgentProvider["id"] | null; again: boolean },
    FoundTools[],
  ];
}
