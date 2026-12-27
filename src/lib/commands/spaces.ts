import type { Workspace } from "../contracts";

/** What the start screen offers: a place for one kind of thing, which can hold projects. */
export interface Space {
  /** "internet" is browsing as usual, and "work" has every project that is nowhere else. */
  id: string;
  name: string;
  icon: string;
  tint: string;
  /** The workspace with its own tabs and notes. Null until it is opened for the first time. */
  homeId: string | null;
  projectIds: string[];
}

export interface SpaceCommands {
  space_list: [undefined, Space[]];
  /** The home of a space, which has no folder. */
  space_open: [{ id: string }, Workspace];
  /** Makes one when `id` is null. Returns its id. */
  space_save: [{ id: string | null; name: string; icon: string; tint: string }, string];
  space_put: [{ id: string; projectId: string }, null];
  /** Deletes its own tabs, notes and conversations. Its projects go to "work". */
  space_remove: [{ id: string }, null];
}
