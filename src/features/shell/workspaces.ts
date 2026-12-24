import type { Workspace } from "../../lib/contracts";

/** The one place for browsing without a project is the only workspace without a folder. */
export const isBrowsing = (workspace: Workspace | null | undefined) =>
  !!workspace && workspace.path === null;
