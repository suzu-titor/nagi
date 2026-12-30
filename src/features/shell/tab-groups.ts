import { createMemo, createRoot, createSignal } from "solid-js";
import { reconcile } from "solid-js/store";
import { session, setTabGroups, setTabs, tabGroups, tabs, workspace } from "../../lib/app-state";
import type { GroupColor, Tab, TabGroup } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { type MenuItem, openMenu, showToast } from "../../ui";
import { attempt, reorderTabs } from "./data";
import { moveGroupTo, moveToItems } from "./places";
import { type Arrangement, arrange, sortTabs, stepGroup } from "./reorder";
import type { ShellActions } from "./types";
import { focusedTabId } from "./view";

export const COLORS: { value: GroupColor; label: string }[] = [
  { value: "grey", label: "Grey" },
  { value: "red", label: "Red" },
  { value: "orange", label: "Orange" },
  { value: "yellow", label: "Yellow" },
  { value: "green", label: "Green" },
  { value: "teal", label: "Teal" },
  { value: "purple", label: "Purple" },
  { value: "pink", label: "Pink" },
];

/** The group whose name is being written. */
export const [naming, setNaming] = createSignal<string | null>(null);

const folded = createRoot(() =>
  createMemo(() => new Set(tabGroups.filter((g) => g.collapsed).map((g) => g.id))),
);
export const foldedGroups = (): ReadonlySet<string> => folded();
export const groupById = (id: string | null | undefined) => tabGroups.find((g) => g.id === id);
const members = (id: string) => sortTabs(tabs).filter((t) => t.groupId === id && !t.pinned);
/** The groups with a tab open, in the order they stand in. */
export const openGroups = () => [
  ...new Set(sortTabs(tabs).flatMap((t) => (t.pinned ? [] : (groupById(t.groupId) ?? [])))),
];
/** The tabs that are on screen: a folded group hides its own. */
export const shownTabs = () =>
  sortTabs(tabs).filter((t) => t.pinned || !foldedGroups().has(t.groupId ?? ""));

/** What to call a group that has no name: what its tabs are, by number. */
export const groupTitle = (group: TabGroup) => {
  if (group.name) return group.name;
  const count = members(group.id).length;
  return count === 1 ? "1 tab" : `${count} tabs`;
};

export const applyArrangement = (next: Arrangement | null) =>
  next ? reorderTabs(next.ids, next.groups) : Promise.resolve();

export async function saveGroup(
  id: string,
  change: Partial<Pick<TabGroup, "name" | "color" | "collapsed">>,
): Promise<void> {
  const before = groupById(id);
  if (!before) return;
  const { name, color, collapsed } = { ...before, ...change };
  const was = { name: before.name, color: before.color, collapsed: before.collapsed };
  setTabGroups((g) => g.id === id, { name, color, collapsed });
  await attempt("Couldn't save the tab group", async () => {
    try {
      await call("tab_group_save", { id, name, color, collapsed });
    } catch (cause) {
      setTabGroups((g) => g.id === id, was);
      throw cause;
    }
  });
}

/** Puts a tab at the end of a group. */
export const addToGroup = (tab: Tab, group: string) => {
  const rest = sortTabs(tabs).filter((t) => t.id !== tab.id);
  const last = rest.findLastIndex((t) => t.groupId === group && !t.pinned);
  return applyArrangement(arrange(sortTabs(tabs), [tab.id], last + 1, group));
};

/** Takes a tab out of its group and puts it right after it. */
export const leaveGroup = (tab: Tab) => {
  const rest = sortTabs(tabs).filter((t) => t.id !== tab.id);
  const last = rest.findLastIndex((t) => t.groupId === tab.groupId && !t.pinned);
  const at = last < 0 ? sortTabs(tabs).findIndex((t) => t.id === tab.id) : last + 1;
  return applyArrangement(arrange(sortTabs(tabs), [tab.id], at, null));
};

/** Begins a group with one tab, where the tab is, and asks for its name. */
export async function newGroup(tab: Tab): Promise<void> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return;
  const used = new Set(openGroups().map((g) => g.color));
  const color =
    COLORS.find((c) => !used.has(c.value))?.value ??
    (COLORS[tabGroups.length % COLORS.length]?.value as GroupColor);
  await attempt("Couldn't make a tab group", async () => {
    const made = await call("tab_group_create", { workspaceId, color });
    setTabGroups(tabGroups.length, made);
    // Out of its old group first, so that it does not split it.
    if (tab.groupId) await leaveGroup(tab);
    const sorted = sortTabs(tabs);
    const at = sorted.findIndex((t) => t.id === tab.id);
    await applyArrangement(arrange(sorted, [tab.id], at, made.id));
    setNaming(made.id);
  });
}

/** Folds a group away or opens it. The tab in use never disappears with it. */
export async function foldGroup(id: string, fold: boolean, actions: ShellActions): Promise<void> {
  if (fold) {
    const own = members(id);
    if (own.some((t) => t.id === focusedTabId())) {
      const others = shownTabs().filter((t) => t.groupId !== id);
      const end = own.at(-1) as Tab;
      const all = sortTabs(tabs);
      const at = all.findIndex((t) => t.id === end.id);
      // The next one after the group, or else the nearest before it.
      const next = others.find((t) => all.findIndex((a) => a.id === t.id) > at) ?? others.at(-1);
      if (next) await actions.selectTab(next.id);
      else await actions.newTab();
    }
  }
  await saveGroup(id, { collapsed: fold });
}

export async function ungroup(id: string): Promise<void> {
  await attempt("Couldn't take the tab group apart", async () => {
    await call("tab_group_remove", { id });
    setTabs((t) => t.groupId === id, { groupId: null });
    setTabGroups(reconcile(tabGroups.filter((g) => g.id !== id)));
  });
}

async function closeGroup(id: string, actions: ShellActions): Promise<void> {
  const own = members(id);
  await attempt("Couldn't close the tab group", async () => {
    // The one on screen last, so that Nagi does not step through each of the others.
    const order = [...own].sort(
      (a, b) => Number(a.id === session.activeTabId) - Number(b.id === session.activeTabId),
    );
    for (const tab of order) await actions.closeTab(tab.id);
  });
  showToast(own.length === 1 ? "Closed 1 tab" : `Closed ${own.length} tabs`, {
    action: {
      label: "Undo",
      run: () =>
        void attempt("Couldn't open the tabs again", async () => {
          for (const tab of own) await actions.reopenTab(tab.id);
        }),
    },
  });
}

const colorItems = (group: TabGroup): MenuItem[] =>
  COLORS.map(({ value, label }) => ({
    label,
    swatch: value,
    checked: group.color === value,
    onSelect: () => void saveGroup(group.id, { color: value }),
  }));

export function openGroupMenu(
  at: MouseEvent,
  group: TabGroup,
  way: { less: string; more: string },
  actions: ShellActions,
): void {
  const sorted = sortTabs(tabs);
  const back = stepGroup(sorted, group.id, -1);
  const on = stepGroup(sorted, group.id, 1);
  openMenu(at, `Tab group ${groupTitle(group)}`, [
    {
      label: "New tab in group",
      icon: "plus",
      onSelect: () =>
        void attempt("Couldn't open a new tab", async () => {
          await saveGroup(group.id, { collapsed: false });
          await actions.newTab();
          const added = tabs.find((t) => t.id === session.activeTabId);
          if (added) await addToGroup(added, group.id);
          document.getElementById("nagi-address")?.focus();
        }),
    },
    { label: "Rename", icon: "edit", onSelect: () => setNaming(group.id) },
    { label: "Colour", items: colorItems(group) },
    "separator",
    { label: way.less, disabled: !back, onSelect: () => void applyArrangement(back) },
    { label: way.more, disabled: !on, onSelect: () => void applyArrangement(on) },
    ...moveToItems(
      group.workspaceId,
      (to) => void moveGroupTo(group.id, group.workspaceId, to, actions),
    ),
    "separator",
    { label: "Ungroup", onSelect: () => void ungroup(group.id) },
    { label: "Close group", icon: "close", onSelect: () => void closeGroup(group.id, actions) },
  ]);
}

/** What the menu of a tab offers about groups. */
export function groupItems(tab: Tab): MenuItem[] {
  if (tab.pinned) return [];
  const others = openGroups().filter((g) => g.id !== tab.groupId);
  const make = { label: "New group", icon: "plus" as const, onSelect: () => void newGroup(tab) };
  return [
    others.length
      ? {
          label: "Add to group",
          items: [
            make,
            "separator",
            ...others.map((g) => ({
              label: groupTitle(g),
              swatch: g.color,
              onSelect: () => void addToGroup(tab, g.id),
            })),
          ],
        }
      : { ...make, label: "Add to new group" },
    ...(tab.groupId ? [{ label: "Remove from group", onSelect: () => void leaveGroup(tab) }] : []),
  ];
}
