/** Putting modes and projects away and bringing them back. Nothing here deletes a project. */

import { workspace } from "../../lib/app-state";
import type { Space } from "../../lib/commands/spaces";
import type { Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { dismissKey, type MenuItem, showToast } from "../../ui";
import { attempt } from "../shell/data";
import type { ShellActions } from "../shell/types";
import {
  archivedIn,
  homeOf,
  INTERNET,
  iconOf,
  lastIn,
  projectsOf,
  putProject,
  reload,
  setArranging,
  setEditing,
  spaceHere,
  spaceOf,
  spaces,
  WORK,
} from "./state";

export type Opens = Pick<ShellActions, "openWorkspace">;

const modeToast = (id: string) => `space-gone:${id}`;
const projectToast = (id: string) => `project-archived:${id}`;

export const dismissArchivedProject = (id: string): void => {
  dismissKey(projectToast(id));
};

/** Browsing as usual is always there, and Work is where projects without a place go. */
export const stays = (space: Space) => space.id === INTERNET || space.id === WORK;

/** To browsing as usual, when what is open is about to be put away. */
async function stepOut(actions: Opens): Promise<void> {
  const usual = spaces().find((s) => s.id === INTERNET);
  await actions.openWorkspace(usual ? await lastIn(usual) : await homeOf({ id: INTERNET }));
}

export const bringBack = (space: Space) =>
  attempt(`Couldn't bring ${space.name} back`, async () => {
    await call("space_restore", { id: space.id });
    await reload();
    dismissKey(modeToast(space.id));
  });

export const archiveMode = (space: Space, actions: Opens) =>
  attempt(`Couldn't archive ${space.name}`, async () => {
    if (workspace() && spaceHere()?.id === space.id) await stepOut(actions);
    await call("space_archive", { id: space.id });
    await reload();
    showToast(`Archived ${space.name}`, {
      key: modeToast(space.id),
      action: { label: "Undo", run: () => void bringBack(space) },
    });
  });

/** Its projects show in Work from then on, and go back with it if it is brought back. */
export const removeMode = (space: Space, actions: Opens) =>
  attempt(`Couldn't remove ${space.name}`, async () => {
    const count = projectsOf(space).length + archivedIn(space).length;
    if (workspace() && workspace()?.id === space.homeId) await stepOut(actions);
    await call("space_remove", { id: space.id });
    await reload();
    const work = spaces().find((s) => s.id === WORK)?.name ?? "Work";
    const moved = count === 1 ? ` Its project is in ${work}.` : ` Its projects are in ${work}.`;
    showToast(`Removed ${space.name}.${count ? moved : ""}`, {
      key: modeToast(space.id),
      action: { label: "Undo", run: () => void bringBack(space) },
    });
  });

/** An archived project leaves the sidebar with all it has. The open one makes way first. */
export const archiveProject = (project: Workspace, actions: Opens) =>
  attempt(`Couldn't archive ${project.name}`, async () => {
    const space = spaceOf(project);
    if (workspace()?.id === project.id) {
      await (space ? actions.openWorkspace(await homeOf(space)) : stepOut(actions));
    }
    const save = async (archived: boolean) => {
      await call("space_project_archive", { id: project.id, archived });
      await reload();
      if (!archived) dismissKey(projectToast(project.id));
    };
    await save(true);
    showToast(`Archived ${project.name}`, {
      key: projectToast(project.id),
      action: { label: "Undo", run: () => void attempt("Couldn't undo that", () => save(false)) },
    });
  });

export const addProject = (space: Space | undefined, _actions?: Opens): void => {
  setEditing({ newProject: space && space.id !== INTERNET ? space : null });
};

/** What can be done to a mode, wherever its menu is. */
export function changeItems(space: Space, actions: Opens): MenuItem[] {
  const put = archivedIn(space);
  const holds = space.id !== INTERNET;
  return [
    ...(holds
      ? [
          {
            label: "Add a project…",
            icon: "folderPlus" as const,
            onSelect: () => addProject(space, actions),
          },
        ]
      : []),
    ...(put.length
      ? [
          {
            label: "Archived projects",
            icon: "archive" as const,
            items: put.map((project) => ({
              label: project.name,
              icon: "folder" as const,
              onSelect: () =>
                void attempt(`Couldn't open ${project.name}`, async () => {
                  await actions.openWorkspace(project);
                  dismissArchivedProject(project.id);
                }),
            })),
          },
        ]
      : []),
    { label: "Name and look…", icon: "edit", onSelect: () => setEditing({ mode: space }) },
    ...(stays(space)
      ? []
      : [
          {
            label: "Archive mode",
            icon: "archive" as const,
            onSelect: () => void archiveMode(space, actions),
          },
          {
            label: "Remove mode",
            icon: "trash" as const,
            onSelect: () => void removeMode(space, actions),
          },
        ]),
    "separator",
    { label: "New mode…", icon: "plus", onSelect: () => setEditing("new") },
    { label: "Arrange modes…", icon: "layers", onSelect: () => setArranging(true) },
  ];
}

/** Which mode a project is in. */
export const moveItem = (project: Workspace): MenuItem => ({
  label: "Move to mode",
  icon: "layers",
  items: spaces()
    .filter((s) => s.id !== INTERNET)
    .map((s) => ({
      label: s.name,
      icon: iconOf(s),
      checked: spaceOf(project)?.id === s.id,
      onSelect: () => void moveToMode(project, s.id),
    })),
});

/** Takes a project to another mode, with a way back. */
export const moveToMode = (project: Workspace, id: string) =>
  attempt(`Couldn't move ${project.name}`, async () => {
    const [from, to] = [spaceOf(project), spaces().find((s) => s.id === id)];
    if (!to || !from || from.id === to.id) return;
    await putProject(project, to);
    const undo = () =>
      void attempt(`Couldn't move ${project.name}`, () => putProject(project, from));
    showToast(`${project.name} is now in ${to.name}`, { action: { label: "Undo", run: undo } });
  });
