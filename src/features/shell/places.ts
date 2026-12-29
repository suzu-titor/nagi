/**
 * What the other projects of a mode have open, for the sidebar, and taking tabs from one to
 * another. Only the open project has its tabs in `tabs`; the rest are read from the core.
 */
import { createEffect, createSignal, on } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import { runtime, syncTabs, tabGroups, tabs, workspace } from "../../lib/app-state";
import type { Place } from "../../lib/commands/spaces";
import type { Tab, TabGroup, Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { type MenuItem, showToast } from "../../ui";
import { homeOf, projectsOf, spaceHere, spaces } from "../spaces/state";
import { attempt, reorderTabs } from "./data";
import { sortTabs } from "./reorder";
import { iconOf } from "./site-icons";
import type { ShellActions } from "./types";

const [places, setPlaces] = createStore<Record<string, Place | undefined>>({});
/** Everything in a place in its order, the open one included. */
export const tabsIn = (id: string): readonly Tab[] =>
  sortTabs(id === workspace()?.id ? tabs : (places[id]?.tabs ?? []));
export const groupsIn = (id: string): readonly TabGroup[] =>
  id === workspace()?.id ? tabGroups : (places[id]?.groups ?? []);

/** The icons of pages that were seen since Nagi was opened, by the tab. */
const [icons, setIcons] = createStore<Record<string, string>>({});
export const iconIn = (tab: Tab) => icons[tab.id] ?? iconOf(tab.url);

/** The projects of the mode on screen, and its home. */
const others = (): string[] => {
  const space = spaceHere();
  if (!space) return [];
  return [...projectsOf(space).map((p) => p.id), ...(space.homeId ? [space.homeId] : [])];
};

export async function refreshPlaces(): Promise<void> {
  const here = workspace()?.id;
  const workspaceIds = others().filter((id) => id !== here);
  if (!workspaceIds.length) return;
  for (const place of (await call("tab_places", { workspaceIds })) ?? []) {
    setPlaces(place.workspaceId, reconcile(place));
  }
}

/** Keeps the other places right for as long as the sidebar is there. */
export function usePlaces(): void {
  // The tabs without a project need a place to be dropped on before it was ever opened.
  createEffect(() => {
    const space = spaceHere();
    if (space && space.homeId === null) void homeOf(space).catch(() => {});
  });
  createEffect(
    on([() => others().join(" "), () => workspace()?.id], () => {
      void refreshPlaces().catch(() => {});
    }),
  );
}
/** Before another project opens, this one's tabs are kept as they are now. */
export function keepPlace(): void {
  const here = workspace();
  if (!here) return;
  const now = { workspaceId: here.id, tabs: unwrap(tabs), groups: unwrap(tabGroups) };
  setPlaces(here.id, reconcile(structuredClone(now)));
  for (const { id } of tabs) {
    const icon = runtime[id]?.favicon;
    if (icon) setIcons(id, icon);
  }
}

/** What is being taken somewhere with the pointer: tabs go to a project, a project to a mode. */
export type Held = "tab" | "project";
/** The place under the pointer that would take what is held. */
export const [target, setTarget] = createSignal<string | null>(null);

/** So far past the edge of its own project a tab still belongs to it, as when it leaves a group. */
const MARGIN = 14;
const near = (y: number, box: DOMRect) => y > box.top - MARGIN && y < box.bottom + MARGIN;

/** The place under the pointer other than `from`, if what is held can go there. */
export function under(e: { clientX: number; clientY: number }, held: Held, from: string) {
  const name = held === "tab" ? "place" : "mode";
  const at = document.elementFromPoint?.(e.clientX, e.clientY)?.closest?.(`[data-${name}]`);
  const id = (at as HTMLElement | null | undefined)?.dataset[name] ?? null;
  if (id === null || id === from) return null;
  const own = held === "tab" && document.querySelector(`[data-place="${CSS.escape(from)}"]`);
  return own && near(e.clientY, own.getBoundingClientRect()) ? null : id;
}

const nameOf = (id: string): string => {
  const space = spaces().find((s) => s.homeId === id);
  if (space) return space.name;
  return projectsHere().find((p) => p.id === id)?.name ?? "the other project";
};
const projectsHere = (): Workspace[] => {
  const space = spaceHere();
  return space ? projectsOf(space) : [];
};

type Opens = Pick<ShellActions, "newTab">;

async function settle(actions: Opens): Promise<void> {
  await Promise.all([syncTabs(), refreshPlaces()]);
  // A project is never without a tab while it is open.
  if (workspace() && tabs.length === 0) await actions.newTab();
}

const amount = (n: number) => (n === 1 ? "Moved 1 tab" : `Moved ${n} tabs`);

/** Takes tabs to the end of another project. They can be put back where they were. */
export function moveTabs(
  ids: readonly string[],
  from: string,
  to: string,
  actions: Opens,
): Promise<unknown> {
  const before = tabsIn(from).map((t) => ({ id: t.id, groupId: t.groupId ?? null }));
  const pinned = tabsIn(from).filter((t) => t.pinned && ids.includes(t.id));
  return attempt(
    ids.length === 1 ? "Couldn't move that tab" : "Couldn't move those tabs",
    async () => {
      await call("tab_move", { ids: [...ids], workspaceId: to });
      await settle(actions);
      const undo = () =>
        void attempt("Couldn't move it back", async () => {
          await call("tab_move", { ids: [...ids], workspaceId: from });
          for (const { id } of pinned) await call("tab_set_pinned", { id, pinned: true });
          await settle(actions);
          if (workspace()?.id !== from) return;
          const now = new Set(tabs.map((t) => t.id));
          const known = before.filter((t) => now.has(t.id));
          const later = tabs.filter((t) => !known.some((k) => k.id === t.id));
          const all = [...known, ...later.map((t) => ({ id: t.id, groupId: t.groupId ?? null }))];
          await reorderTabs(
            all.map((t) => t.id),
            all.map((t) => t.groupId),
          );
        });
      showToast(`${amount(ids.length)} to ${nameOf(to)}`, { action: { label: "Undo", run: undo } });
    },
  );
}
export const moveGroupTo = (id: string, from: string, to: string, actions: Opens) =>
  attempt("Couldn't move that tab group", async () => {
    const count = tabsIn(from).filter((t) => t.groupId === id).length;
    const move = async (workspaceId: string) => {
      await call("tab_group_move", { id, workspaceId });
      await settle(actions);
    };
    await move(to);
    const undo = () => void attempt("Couldn't move it back", () => move(from));
    showToast(`${amount(count)} to ${nameOf(to)}`, { action: { label: "Undo", run: undo } });
  });

/** For the menu of a tab or a group: the other projects of this mode, and its own tabs. */
export function moveToItems(from: string, move: (to: string) => void): MenuItem[] {
  const space = spaceHere();
  if (!space) return [];
  const items: MenuItem[] = projectsOf(space)
    .filter((p) => p.id !== from)
    .map((p) => ({ label: p.name, icon: "folder", onSelect: () => move(p.id) }));
  const { homeId } = space;
  if (homeId && homeId !== from) {
    if (items.length) items.push("separator");
    items.push({ label: "No project", onSelect: () => move(homeId) });
  }
  return items.length ? [{ label: "Move to project", icon: "folder", items }] : [];
}
