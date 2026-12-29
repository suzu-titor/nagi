/** What can be done to a project, and the list of the projects of a mode. */
import { session, workspace } from "../../lib/app-state";
import type { Space } from "../../lib/commands/spaces";
import type { Workspace } from "../../lib/contracts";
import type { MenuItem } from "../../ui";
import {
  addProject,
  archiveProject,
  INTERNET,
  iconOf,
  lookOf,
  moveItem,
  projectsOf,
  setEditing,
} from "../spaces";
import { isSampleWorkspace, removeSample, setTrusted } from "./data";
import type { ShellActions } from "./types";
import { enterHome, enterProject } from "./way-back";

export function projectItems(
  project: Workspace,
  { actions, onTrust }: { actions: ShellActions; onTrust: () => void },
): MenuItem[] {
  const open = project.id === workspace()?.id;
  return [
    ...(open
      ? []
      : [
          {
            label: "Open",
            icon: iconOf(lookOf(project.id)),
            onSelect: () => void enterProject(project, actions, { layout: session.layout }),
          },
        ]),
    { label: "Name and look…", icon: "edit", onSelect: () => setEditing({ project }) },
    moveItem(project),
    project.trusted
      ? {
          label: "Stop trusting this project",
          icon: "shield",
          onSelect: () => void setTrusted(project, false),
        }
      : {
          label: "Trust this project…",
          icon: "shield",
          // The question is about the project on screen.
          onSelect: () =>
            void (async () => {
              if (!open) await enterProject(project, actions, { layout: session.layout });
              if (workspace()?.id === project.id) onTrust();
            })(),
        },
    "separator",
    {
      label: "Archive project",
      icon: "archive",
      onSelect: () => void archiveProject(project, actions),
    },
    ...(isSampleWorkspace(project)
      ? [
          {
            label: "Remove sample project",
            icon: "trash" as const,
            danger: true,
            onSelect: () => void removeSample(project, () => actions.closeWorkspace()),
          },
        ]
      : []),
  ];
}

/** Every project of the mode, the one that is open marked. Another one keeps the workspace. */
export function placeItems(space: Space, actions: ShellActions): MenuItem[] {
  const at = { layout: session.layout };
  const here = workspace()?.id;
  if (space.id === INTERNET) return [];
  return [
    { heading: space.name },
    ...projectsOf(space).map((p) => ({
      label: p.name,
      icon: iconOf(lookOf(p.id)),
      checked: p.id === here,
      onSelect: () => void enterProject(p, actions, at),
    })),
    {
      label: "No project",
      checked: here === space.homeId,
      onSelect: () => void enterHome(space, actions, at),
    },
    "separator",
    {
      label: "Add a project…",
      icon: "folderPlus",
      onSelect: () => void addProject(space, actions),
    },
  ];
}
