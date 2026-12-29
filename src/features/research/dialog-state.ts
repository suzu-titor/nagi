/** Which dialog of Research is open. They are drawn once, above whatever part is on screen. */
import { createSignal } from "solid-js";
import { session, tabs, workspace } from "../../lib/app-state";
import type { Research, ResearchFolder, ResearchSource } from "../../lib/commands/research";
import type { MenuItem } from "../../ui";
import { sortTabs } from "../shell/reorder";
import { NEW_TAB } from "../shell/sites";
import { studying } from "../shell/view";
import { addSelection, addTabs } from "./collect";
import { saved } from "./state";

/** "saved" only for a question on the home. */
export type AddFrom = "address" | "tabs" | "file" | "note" | "saved";
export const [adding, setAdding] = createSignal<AddFrom | null>(null);
export const [editing, setEditing] = createSignal<Research | "new" | { notebookId: string } | null>(
  null,
);
export const [editingSource, setEditingSource] = createSignal<ResearchSource | null>(null);
/** "new" makes a folder. A source with it goes in at once. */
export const [naming, setNaming] = createSignal<{
  folder: ResearchFolder | null;
  made?: (folder: ResearchFolder) => void;
} | null>(null);

/** Looking for something by name, from the sidebar of the home. */
export const [searching, setSearching] = createSignal(false);

/** The sources a summary was asked of. The dialog says what goes along before anything does. */
export const [summarizing, setSummarizing] = createSignal<ResearchSource[] | null>(null);

/** Open pages. A new tab has nothing to collect. */
export const openPages = () => sortTabs(tabs).filter((t) => t.url !== NEW_TAB);
export const hasFiles = () => workspace()?.path != null;

/** Everything that can become a source, in one menu. */
export function addMenu(): MenuItem[] {
  const page = studying() ? undefined : openPages().find((t) => t.id === session.activeTabId);
  return [
    ...(page
      ? [
          {
            label: "This page",
            icon: "browse" as const,
            onSelect: () => void addTabs([page.id]),
          },
          { label: "The selected text", onSelect: () => void addSelection(page.id) },
          "separator" as const,
        ]
      : []),
    { label: "Address…", icon: "search", onSelect: () => setAdding("address") },
    {
      label: "Open tabs…",
      icon: "rail",
      disabled: openPages().length === 0,
      onSelect: () => setAdding("tabs"),
    },
    ...(hasFiles()
      ? [
          {
            label: "File from this project…",
            icon: "file" as const,
            onSelect: () => setAdding("file"),
          },
        ]
      : []),
    { label: "Notebook page…", icon: "notebook", onSelect: () => setAdding("note") },
  ];
}

/** What can go along with a question that is in no research yet. */
export const questionMenu = (): MenuItem[] => [
  {
    label: "Open tabs…",
    icon: "rail",
    disabled: openPages().length === 0,
    onSelect: () => setAdding("tabs"),
  },
  { label: "Address…", icon: "search", onSelect: () => setAdding("address") },
  ...(hasFiles()
    ? [
        {
          label: "File from this project…",
          icon: "file" as const,
          onSelect: () => setAdding("file"),
        },
      ]
    : []),
  { label: "Notebook…", icon: "notebook", onSelect: () => setAdding("note") },
  {
    label: "Saved source…",
    icon: "research",
    disabled: !saved.some((s) => s.characters > 0),
    onSelect: () => setAdding("saved"),
  },
];
