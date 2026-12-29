/** Spaces: the places the start screen offers, each with a home of its own and its projects. */
import { createSignal } from "solid-js";
import { setWorkspaces, workspace, workspaces } from "../../lib/app-state";
import type { Space } from "../../lib/commands/spaces";
import type { Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import type { IconName } from "../../ui";

export const INTERNET = "internet";
const WORK = "work";

export const [spaces, setSpaces] = createSignal<Space[]>([]);
/** The space whose name and look are being changed, or "new". */
export const [editing, setEditing] = createSignal<Space | "new" | null>(null);
export const [removing, setRemoving] = createSignal<Space | null>(null);

export const SPACE_ICONS: readonly { id: IconName; label: string }[] = [
  { id: "globe", label: "Globe" },
  { id: "book", label: "Book" },
  { id: "briefcase", label: "Briefcase" },
  { id: "build", label: "Code" },
  { id: "tool", label: "Tools" },
  { id: "heart", label: "Heart" },
  { id: "home", label: "House" },
  { id: "game", label: "Game" },
  { id: "sound", label: "Sound" },
  { id: "star", label: "Star" },
  { id: "thought", label: "Idea" },
  { id: "calm", label: "Waves" },
];
export const TINTS: readonly { id: string; label: string }[] = [
  { id: "mist", label: "Mist" },
  { id: "lamp", label: "Lamplight" },
  { id: "dusk", label: "Dusk" },
  { id: "moss", label: "Moss" },
  { id: "clay", label: "Clay" },
  { id: "slate", label: "Slate" },
];
export const iconOf = (space: Pick<Space, "icon">): IconName =>
  SPACE_ICONS.find((i) => i.id === space.icon)?.id ?? "folder";

export async function loadSpaces(): Promise<void> {
  setSpaces((await call("space_list")) ?? []);
}

const byId = (id: string) => spaces().find((s) => s.id === id);

/** The space a project is in, or whose home this is. */
export function spaceOf(place: Workspace | null | undefined): Space | undefined {
  if (!place) return undefined;
  if (place.path === null) {
    return spaces().find((s) => s.homeId === place.id) ?? byId(INTERNET);
  }
  return spaces().find((s) => s.projectIds.includes(place.id)) ?? byId(WORK);
}

/** Browsing as usual, where conversations go when Nagi closes. */
export const isInternet = (place: Workspace | null | undefined): boolean =>
  !!place &&
  place.path === null &&
  !spaces().some((s) => s.id !== INTERNET && s.homeId === place.id);

/** Its projects, the one used last first. */
export const projectsOf = (space: Space): Workspace[] =>
  workspaces()
    .filter((w) => w.path !== null && spaceOf(w)?.id === space.id)
    .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);

/** The home of a space, made if it was never opened. */
export async function homeOf(space: Pick<Space, "id">): Promise<Workspace> {
  const home = await call("space_open", { id: space.id });
  if (!workspaces().some((w) => w.id === home.id)) {
    const [all] = await Promise.all([call("workspace_list"), loadSpaces()]);
    setWorkspaces(all);
  }
  return home;
}

export async function putProject(project: Workspace, space: Pick<Space, "id">): Promise<void> {
  await call("space_put", { id: space.id, projectId: project.id });
  await loadSpaces();
}

/**
 * A project that is new here goes into the space it was added from. One that was here before
 * stays where it was put, unless a space was asked for.
 */
export async function takeIn(
  project: Workspace,
  before: readonly Workspace[],
  asked?: Pick<Space, "id">,
): Promise<void> {
  const isNew = !before.some((w) => w.id === project.id);
  const into = asked ?? (isNew ? spaceOf(workspace()) : undefined);
  if (!into || into.id === INTERNET || spaceOf(project)?.id === into.id) return;
  await putProject(project, into);
}
