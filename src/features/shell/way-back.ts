/** Going to a mode, a project or a tab of another project, and back to where the person was. */
import { createSignal } from "solid-js";
import { type Arrival, workspace, workspaces } from "../../lib/app-state";
import type { Space } from "../../lib/commands/spaces";
import type { Workspace } from "../../lib/contracts";
import { homeOf, lastIn, spaceHere, spaces } from "../spaces/state";
import { attempt } from "./data";
import type { ShellActions } from "./types";

type Opens = Pick<ShellActions, "openWorkspace">;

const [left, setLeft] = createSignal<string | null>(null);
/** True after following work to another project, until the person goes anywhere themselves. */
const [visiting, setVisiting] = createSignal(false);
/** The project that is about to be visited. */
let next: string | null = null;

/** What was open before this, as long as it is still there. */
export const cameFrom = (): Workspace | null => {
  const id = left();
  return id === workspace()?.id ? null : (workspaces().find((w) => w.id === id) ?? null);
};
/** Where a visit leads back to. */
export const visitFrom = () => (visiting() ? cameFrom() : null);

/** Called for every change of project, before it. */
export function leaving(to: Pick<Workspace, "id">): void {
  const here = workspace();
  if (!here || here.id === to.id) return;
  setLeft(here.id);
  setVisiting(next === to.id);
  next = null;
}
/** The coming change to this project is only to look at something there. */
export function visit(workspaceId: string): void {
  next = workspaceId === workspace()?.id ? null : workspaceId;
}

export const goBack = async (actions: Opens): Promise<void> => {
  const to = cameFrom();
  if (to) await attempt(`Couldn't go back to ${to.name}`, () => actions.openWorkspace(to));
};

/** Another mode, as it was left. */
export const enterMode = (space: Space, actions: Opens) =>
  attempt(`Couldn't open ${space.name}`, async () => {
    if (spaceHere()?.id === space.id && workspace()) return;
    await actions.openWorkspace(await lastIn(space));
  });
/** The mode without any project. */
export const enterHome = (space: Space, actions: Opens, at?: Arrival) =>
  attempt(`Couldn't open ${space.name}`, async () => {
    await actions.openWorkspace(await homeOf(space), at);
  });
export const enterProject = (project: Workspace, actions: Opens, at?: Arrival) =>
  attempt(`Couldn't open ${project.name}`, () => actions.openWorkspace(project, at));

/** For the keys: the modes are counted as they stand in the sidebar. */
export function nthMode(n: number, actions: Opens): boolean {
  const space = spaces()[n - 1];
  if (space) void enterMode(space, actions);
  return space !== undefined;
}
