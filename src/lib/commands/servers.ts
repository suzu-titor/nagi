/** Web servers on this computer that belong to a project. Command name -> [arguments, result]. */
export interface DevServer {
  port: number;
  url: string;
  workspaceId: string;
  /** The name of its project. */
  project: string;
  /** Such as "node". */
  program: string;
  /** Nagi started it, so it can be stopped from here. */
  ours: boolean;
}

export interface ServerCommands {
  /** Those of all projects, the ones of this project first. */
  servers_list: [{ workspaceId: string }, DevServer[]];
  servers_stop: [{ port: number }, null];
}
