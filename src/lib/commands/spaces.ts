import type { Tab, TabGroup, Workspace } from "../contracts";

/** How a project looks and stands in the sidebar. Its name is the workspace's. */
export interface SpaceProject {
  id: string;
  icon: string;
  tint: string;
  /** Whether it stays closed in the sidebar while another project is open. */
  folded: boolean;
  archivedAt: number | null;
}

/** A mode, as the interface calls it: a place for one part of life, which can hold projects. */
export interface Space {
  /** "internet" is browsing as usual, and "work" has every project that is nowhere else. */
  id: string;
  name: string;
  icon: string;
  tint: string;
  /** The workspace with its own tabs and notes. Null until it is opened for the first time. */
  homeId: string | null;
  /** What was open in it last: one of its projects or its home. */
  lastId: string | null;
  archivedAt: number | null;
  /** Kept for 30 days from then, and deleted after that. */
  removedAt: number | null;
  /** In their order. */
  projects: SpaceProject[];
}

/** What a project has open, for a list that shows it while another one is on screen. */
export interface Place {
  workspaceId: string;
  tabs: Tab[];
  groups: TabGroup[];
}

export interface SpaceCommands {
  /** Archived and removed ones are among them. */
  space_list: [undefined, Space[]];
  /** The home of a mode, which has no folder. */
  space_open: [{ id: string }, Workspace];
  /** Makes one when `id` is null. Returns its id. */
  space_save: [{ id: string | null; name: string; icon: string; tint: string }, string];
  space_order: [{ ids: string[] }, null];
  space_put: [{ id: string; projectId: string }, null];
  space_archive: [{ id: string }, null];
  /** Takes it away for now. Its projects show in "work" until it is brought back. */
  space_remove: [{ id: string }, null];
  /** From the archive, or after it was removed. */
  space_restore: [{ id: string }, null];
  /** Deletes a removed one with its own tabs, notes and conversations. */
  space_erase: [{ id: string }, null];
  space_project_save: [{ id: string; name: string; icon: string; tint: string }, null];
  space_project_fold: [{ id: string; folded: boolean }, null];
  space_project_order: [{ ids: string[] }, null];
  space_project_archive: [{ id: string; archived: boolean }, null];
  tab_places: [{ workspaceIds: string[] }, Place[]];
  /** Puts tabs at the end of another project, in no group and not pinned. */
  tab_move: [{ ids: string[]; workspaceId: string }, null];
  tab_group_move: [{ id: string; workspaceId: string }, null];
}
