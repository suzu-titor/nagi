/** Sticky notes. Each is a page of its project's notebook for them, with a colour and a pin. */
import type { Note, PageSource } from "../contracts";

export const TINTS = ["straw", "sage", "rose", "lilac", "clay", "plain"] as const;
export type Tint = (typeof TINTS)[number];

export interface Sticky extends Note {
  tint: Tint;
  pinned: boolean;
}

export interface StickyCommands {
  /** Those of every project, changed last first. */
  sticky_list: [undefined, Sticky[]];
  sticky_create: [
    { workspaceId: string; title: string; body: string; sources: PageSource[]; tint: Tint },
    Sticky,
  ];
  /** Changes neither the text nor the time it was edited. */
  sticky_look: [{ workspaceId: string; id: string; tint: Tint; pinned: boolean }, null];
  /** Makes it a page. Without a notebook it goes into the one that changed last. */
  sticky_to_notebook: [
    { workspaceId: string; id: string; toWorkspaceId: string; notebookId: string | null },
    Note,
  ];
}
