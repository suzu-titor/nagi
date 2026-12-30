/** Modes: the parts of life Nagi is divided into, each with a home of its own and its projects. */
import { createMemo, createRoot, createSignal } from "solid-js";
import { setWorkspaces, workspace, workspaces } from "../../lib/app-state";
import type { Space, SpaceProject } from "../../lib/commands/spaces";
import type { Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import type { IconName } from "../../ui";

export const INTERNET = "internet";
export const WORK = "work";

/** All of them, with the archived and the removed ones, which can come back. */
export const [allSpaces, setSpaces] = createSignal<Space[]>([]);
/** The ones there are to go to. */
export const spaces = createRoot(() =>
  createMemo(() => allSpaces().filter((s) => s.archivedAt === null && s.removedAt === null)),
);

/** What a dialog is open for: a mode, a project, a new mode, or a new project. */
export type Editing =
  { mode: Space } | { project: Workspace } | { newProject: Space | null } | "new";
export const [editing, setEditing] = createSignal<Editing | null>(null);
export const [erasing, setErasing] = createSignal<Space | null>(null);
/** The dialog with all modes, for their order and to bring some back. */
export const [arranging, setArranging] = createSignal(false);

export const SPACE_ICONS: readonly { id: IconName; label: string }[] = [
  { id: "globe", label: "Globe" },
  { id: "folder", label: "Folder" },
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
export const iconOf = (thing: Pick<Space, "icon">): IconName =>
  SPACE_ICONS.find((i) => i.id === thing.icon)?.id ?? "folder";

/** Counts the changes made here, and ends when all of them are kept. */
let changes = 0;
let kept: Promise<unknown> = Promise.resolve();
export async function loadSpaces(): Promise<void> {
  for (;;) {
    const asked = changes;
    await kept;
    const all = (await call("space_list")) ?? [];
    // A list from before a change would undo it on screen.
    if (asked === changes) return void setSpaces(all);
  }
}
/** Modes and projects together, as they change together. */
export async function reload(): Promise<void> {
  const [all] = await Promise.all([call("workspace_list"), loadSpaces()]);
  setWorkspaces(all);
}

const byId = (id: string) => allSpaces().find((s) => s.id === id);

/** The mode a project is in, or whose home this is. */
export function spaceOf(place: Pick<Workspace, "id" | "path"> | null | undefined) {
  if (!place) return undefined;
  if (place.path === null) {
    return allSpaces().find((s) => s.homeId === place.id) ?? byId(INTERNET);
  }
  return allSpaces().find((s) => s.projects.some((p) => p.id === place.id)) ?? byId(WORK);
}
/** The mode on screen. */
export const spaceHere = () => spaceOf(workspace());

/** Browsing as usual, where conversations go when Nagi closes. */
export const isInternet = (place: Workspace | null | undefined): boolean =>
  !!place &&
  place.path === null &&
  !allSpaces().some((s) => s.id !== INTERNET && s.homeId === place.id);

const PLAIN: Omit<SpaceProject, "id"> = {
  ...{ icon: "folder", tint: "slate", folded: true, archivedAt: null },
};
const looks = createRoot(() =>
  createMemo(() => new Map(allSpaces().flatMap((s) => s.projects.map((p) => [p.id, p] as const)))),
);
/** The icon, colour and standing of a project. One that is new here is plain. */
export const lookOf = (id: string): SpaceProject => looks().get(id) ?? { id, ...PLAIN };

function inside(space: Space, archived: boolean): Workspace[] {
  const place = (w: Workspace) => space.projects.findIndex((p) => p.id === w.id);
  // One that the list does not have yet stands at the end.
  const at = (w: Workspace) => (place(w) < 0 ? Number.MAX_SAFE_INTEGER : place(w));
  return workspaces()
    .filter(
      (w) =>
        w.path !== null &&
        spaceOf(w)?.id === space.id &&
        (lookOf(w.id).archivedAt !== null) === archived,
    )
    .sort((a, b) => at(a) - at(b));
}
/** Its projects in their order, without the archived ones. */
export const projectsOf = (space: Space): Workspace[] => inside(space, false);
export const archivedIn = (space: Space): Workspace[] => inside(space, true);
export function countIn(space: Space): string {
  if (space.id === INTERNET) return "Just browsing";
  const count = projectsOf(space).length;
  return count === 0 ? "No projects yet" : count === 1 ? "1 project" : `${count} projects`;
}

/** The home of a mode, made if it was never opened. */
export async function homeOf(space: Pick<Space, "id">): Promise<Workspace> {
  const home = await call("space_open", { id: space.id });
  if (!workspaces().some((w) => w.id === home.id)) await reload();
  return home;
}
/** What a mode comes back with: the project that was open in it, or else its home. */
export async function lastIn(space: Space): Promise<Workspace> {
  // The newest list knows it best, as this may be one from before.
  const last = (byId(space.id) ?? space).lastId;
  const known = last === null ? undefined : workspaces().find((w) => w.id === last);
  return known ?? homeOf(space);
}

/** Changes how something looks or stands at once, and back again if the core refuses. */
export async function change(
  next: (all: Space[]) => Space[],
  save: () => Promise<unknown>,
): Promise<void> {
  const before = allSpaces();
  changes += 1;
  const mine = changes;
  setSpaces(next(before));
  const saving = save();
  kept = Promise.allSettled([kept, saving]);
  try {
    await saving;
  } catch (cause) {
    // Another change may stand on this one, so only the core knows what holds.
    if (mine === changes) setSpaces(before);
    else await loadSpaces().catch(() => {});
    throw cause;
  }
}
const eachProject = (all: Space[], id: string, to: Partial<SpaceProject>) =>
  all.map((s) => ({
    ...s,
    projects: s.projects.map((p) => (p.id === id ? { ...p, ...to } : p)),
  }));

export const foldProject = (id: string, folded: boolean) =>
  change(
    (all) => eachProject(all, id, { folded }),
    () => call("space_project_fold", { id, folded }),
  );

/** In the order of `ids`, with whatever is not among them left where it is. */
function ordered<T extends { id: string }>(all: readonly T[], ids: readonly string[]): T[] {
  const moved = ids.flatMap((id) => all.find((x) => x.id === id) ?? []);
  return all.map((x) => (ids.includes(x.id) ? (moved.shift() ?? x) : x));
}
export const orderProjects = (ids: string[]) =>
  change(
    (all) => all.map((s) => ({ ...s, projects: ordered(s.projects, ids) })),
    () => call("space_project_order", { ids }),
  );
export const orderModes = (ids: string[]) =>
  change(
    (all) => ordered(all, ids),
    () => call("space_order", { ids }),
  );
/** The ids with one of them a place further on or back, or null at an end. */
export function stepped(ids: readonly string[], id: string, by: 1 | -1): string[] | null {
  const at = ids.indexOf(id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  next.splice(to, 0, ...next.splice(at, 1));
  return next;
}

export async function putProject(project: Workspace, space: Pick<Space, "id">): Promise<void> {
  await call("space_put", { id: space.id, projectId: project.id });
  await loadSpaces();
}

/**
 * A project that is new here goes into the mode it was added from. One that was here before
 * stays where it was put, unless a mode was asked for.
 */
export async function takeIn(
  project: Workspace,
  before: readonly Workspace[],
  asked?: Pick<Space, "id">,
): Promise<void> {
  const isNew = !before.some((w) => w.id === project.id);
  const into = asked ?? (isNew ? spaceHere() : undefined);
  // Its look and place are known once it is on the list.
  if (isNew) await loadSpaces();
  if (!into || into.id === INTERNET || spaceOf(project)?.id === into.id) return;
  await putProject(project, into);
}
