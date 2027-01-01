import { type Accessor, createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { runtime, session, tabs, workspace } from "../../lib/app-state";
import type { Tab, TabGroup } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { tabsOnly } from "../../lib/windows";
import { Icon, IconButton, type MenuItem, openMenu, useGlide, useListMotion } from "../../ui";
import { closeItems, duplicateItem } from "../browser/trail";
import { type Carry, openAside } from "../windows/carry";
import { arrivals, carryTab, tabOver } from "../windows/tab";
import { attempt } from "./data";
import { hiddenByTiles, pinTabItem } from "./PinnedTiles";
import { moveGroupTo, moveTabs, moveToItems, setTarget, target, under } from "./places";
import { RenameField } from "./RenameField";
import {
  type Arrangement,
  arrange,
  type Drop,
  dropAt,
  type Extent,
  linesOf,
  sortTabs,
  stepGroup,
  stepTab,
} from "./reorder";
import { SiteMark } from "./SiteDialog";
import { keysOf } from "./shortcuts";
import { NEW_TAB } from "./sites";
import {
  applyArrangement,
  foldedGroups,
  foldGroup,
  groupById,
  groupItems,
  groupTitle,
  naming,
  openGroupMenu,
  saveGroup,
  setNaming,
} from "./tab-groups";
import { silent, soundItems } from "./tab-sound";
import { tabTitle } from "./tab-title";
import type { ShellActions } from "./types";
import { focusedTabId } from "./view";

/** Between two tabs along the top. */
export const GAP = 4;
const DRAG_START = 5;
/** So near an end of the list, a tab that is dragged takes the list along. */
const EDGE = 26;
/** What a list scrolls in, if it is longer than its place. */
function scrollerOf(list: HTMLElement): HTMLElement | null {
  for (let at: HTMLElement | null = list; at; at = at.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(at);
    const [x, y] = [at.scrollWidth - at.clientWidth, at.scrollHeight - at.clientHeight];
    if ((x > 1 && /auto|scroll/.test(overflowX)) || (y > 1 && /auto|scroll/.test(overflowY)))
      return at;
  }
  return null;
}
/** This far beside the list a tab comes out of the window. */
const TEAR = 30;
/** The least a tab along the top keeps its title in, as arrangement.css draws it. */
export const NARROWEST = 120;

/** The project's tabs: down the sidebar, or with `across` along the top. */
export function TabList(props: {
  onSelect: (id: string) => void;
  actions: ShellActions;
  across?: boolean;
  /** An arrow key went past an end of the list. */
  onBeyond?: (by: 1 | -1) => void;
}) {
  const sorted = createMemo(() => sortTabs(tabs));
  const hidden = createMemo<ReadonlySet<string>>(() =>
    props.across || tabsOnly() ? new Set() : hiddenByTiles(),
  );
  const lines = createMemo(() => linesOf(sorted(), foldedGroups(), hidden()));
  // What <For> goes by, so that a row stays itself while the list around it changes.
  const keys = createMemo(() => lines().map((l) => ("group" in l ? `group ${l.group}` : l.tab)));
  const hasCurrent = createMemo(() => keys().includes(focusedTabId() ?? ""));
  const firstTab = createMemo(() => {
    const first = lines().find((l) => "tab" in l);
    return first && "tab" in first ? first.tab : undefined;
  });
  const [drag, setDrag] = createSignal<{ key: string; drop: Drop } | null>(null);
  const [said, setSaid] = createSignal("");
  let list!: HTMLUListElement;
  let dragged = false;
  /** The keys that step through the list, and what a move is called. */
  const way = () =>
    props.across
      ? {
          back: "ArrowLeft",
          on: "ArrowRight",
          less: "Move left",
          more: "Move right",
          after: "Close tabs to the right",
        }
      : {
          back: "ArrowUp",
          on: "ArrowDown",
          less: "Move up",
          more: "Move down",
          after: "Close tabs below",
        };
  // Alt and an arrow sideways already mean back and forward.
  const moves = (e: KeyboardEvent) =>
    props.across ? e.ctrlKey && e.shiftKey : e.altKey && !e.ctrlKey;
  const chord = () => (props.across ? "Ctrl+Shift+" : "Alt+");
  useGlide(() => list, focusedTabId, ".sb-row[data-current]");
  useListMotion(() => list, { across: () => props.across === true, leaving: true });
  // The strip along the top does this itself, once it knows its own width.
  createEffect(
    on([() => keys().length, focusedTabId], ([count, id], before) => {
      if (props.across) return;
      // One that goes elsewhere in the list is no reason to leave the place looked at.
      if (before && before[1] === id && count <= before[0]) return;
      queueMicrotask(() =>
        list?.querySelector("[aria-current]")?.scrollIntoView?.({ block: "nearest" }),
      );
    }),
  );

  const focusRow = (key: string | undefined) =>
    key && list.querySelector<HTMLElement>(`[data-line="${CSS.escape(key)}"]`)?.focus();
  /** Saves a move, says it, and keeps the keyboard on the row, which moving would drop. */
  const move = (key: string, what: string, next: Arrangement | null) => {
    if (!next) return;
    void applyArrangement(next);
    const tab = tabs.find((t) => t.id === key);
    const group = tab && groupById(next.groups[next.ids.indexOf(tab.id)]);
    const inside = group ? `, in the group ${groupTitle(group)}` : "";
    const at = keys().indexOf(key) + 1;
    setSaid(`${what} moved to position ${at} of ${keys().length}${inside}`);
    queueMicrotask(() => focusRow(key));
  };
  const step = (tab: Tab, by: 1 | -1) => stepTab(sorted(), tab.id, by, foldedGroups(), hidden());

  /** The tab that is out of the window now, under the pointer. */
  const [out, setOut] = createSignal<string | null>(null);
  const extentsNow = (): Extent[] =>
    // Without one that was closed and is still fading.
    [...list.querySelectorAll(":scope > :not([data-leaving])")].map((li) => {
      const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = li as HTMLElement;
      return props.across
        ? { start: offsetLeft, size: offsetWidth }
        : { start: offsetTop, size: offsetHeight };
    });
  /**
   * The line before which a tab from another window would go in: never among the pinned ones,
   * and at the end when it is let go beside the list.
   */
  const slotFor = (at: { x: number; y: number }): number => {
    const box = list.getBoundingClientRect();
    const along = props.across ? at.x - box.left : at.y - box.top;
    const within = props.across ? along <= box.width + 40 : at.y <= box.bottom + 40;
    const all = lines();
    const pins = all.filter((l) => "tab" in l && tabs.find((t) => t.id === l.tab)?.pinned).length;
    if (!within) return all.length;
    const slot = extentsNow().filter((e) => along > e.start + e.size / 2).length;
    return Math.max(pins, slot);
  };
  const coming = createMemo(() => {
    const at = tabOver();
    return at && list ? slotFor(at) : null;
  });
  /** One from another window has been let go here. It has come with the others by now. */
  arrivals((id, at) => {
    const line = lines()[slotFor(at)];
    const rest = sorted().filter((t) => t.id !== id);
    const before = !line
      ? undefined
      : "tab" in line
        ? line.tab
        : rest.find((t) => !t.pinned && t.groupId === line.group)?.id;
    const slot = before && before !== id ? rest.findIndex((t) => t.id === before) : rest.length;
    void applyArrangement(arrange(sorted(), [id], slot, null));
    props.onSelect(id);
  });

  const shift = (index: number): string | undefined => {
    const from = coming();
    const room = props.across ? NARROWEST / 2 : 14;
    const px = from === null ? drag()?.drop.shifts[index] : index >= from ? room : 0;
    return px ? (props.across ? `translateX(${px}px)` : `translateY(${px}px)`) : undefined;
  };

  const startDrag = (
    e: PointerEvent & { currentTarget: HTMLElement },
    key: string,
    what: string,
  ) => {
    dragged = false;
    if (e.button !== 0) return;
    const row = e.currentTarget;
    const axis = props.across ? "clientX" : "clientY";
    const start = e[axis];
    /** What the list scrolls in, how far it can go, and where it was. */
    const box = scrollerOf(list);
    const scrolled = () => (box ? (props.across ? box.scrollLeft : box.scrollTop) : 0);
    const least = scrolled();
    const most = box
      ? props.across
        ? box.scrollWidth - box.clientWidth
        : box.scrollHeight - box.clientHeight
      : 0;
    let last: PointerEvent | null = null;
    let edging = 0;
    /** Held near an end of a long list, it goes on that way. */
    const edge = () => {
      edging = 0;
      if (!box || !last || !dragged || carried || target()) return;
      const seen = box.getBoundingClientRect();
      const [near, far] = props.across ? [seen.left, seen.right] : [seen.top, seen.bottom];
      const into = Math.min(0, last[axis] - near - EDGE) + Math.max(0, last[axis] - far + EDGE);
      if (!into) return;
      const to = Math.max(
        0,
        Math.min(most, scrolled() + Math.sign(into) * Math.min(14, 2 + Math.abs(into) / 3)),
      );
      if (to === scrolled()) return;
      if (props.across) box.scrollLeft = to;
      else box.scrollTop = to;
      onMove(last);
    };
    const onScroll = () => {
      if (last && dragged && !edging) onMove(last);
    };
    let extents: Extent[] = [];
    let carried: Carry | null = null;
    /** How far beside the list, or past the edge of the window, the pointer is. */
    const beside = (m: PointerEvent) => {
      const box = list.getBoundingClientRect();
      const across = props.across
        ? Math.max(box.top - m.clientY, m.clientY - box.bottom)
        : Math.max(box.left - m.clientX, m.clientX - box.right);
      const past = props.across
        ? Math.max(-m.clientX, m.clientX - innerWidth)
        : Math.max(-m.clientY, m.clientY - innerHeight);
      return Math.max(across, past);
    };
    const onMove = (m: PointerEvent) => {
      last = m;
      if (!edging && box) edging = requestAnimationFrame(edge);
      const by = m[axis] - start + scrolled() - least;
      const tab = tabs.find((t) => t.id === key);
      const pulled = tab ? beside(m) : 0;
      if (!dragged && Math.abs(by) < DRAG_START && pulled <= 0) return;
      if (!dragged) {
        row.setPointerCapture(m.pointerId);
        // Where every row is now. While they move aside, this stays the measure.
        extents = extentsNow();
      }
      dragged = true;
      if (overPlace(m)) return;
      if (carried) {
        if (pulled > TEAR / 2) return carried.move(m);
        // Back over the list it is one of its rows again.
        carried.cancel();
        carried = null;
        setOut(null);
      } else if (tab && pulled > TEAR) {
        carried = carryTab(tab, m);
        if (carried) {
          setDrag(null);
          setOut(key);
          return;
        }
      }
      const at = keys().indexOf(key);
      setDrag({ key, drop: dropAt(sorted(), lines(), extents, foldedGroups(), at, by) });
    };
    /** Over another project it goes there, and nothing makes room for it here. */
    const overPlace = (m: PointerEvent): boolean => {
      const here = workspace()?.id;
      const to = here && !tabsOnly() ? under(m, "tab", here) : null;
      setTarget(to);
      if (!to) return false;
      carried?.cancel();
      carried = null;
      setOut(null);
      const at = keys().indexOf(key);
      const shifts = lines().map((_, i) => (i === at ? m[axis] - start + scrolled() - least : 0));
      setDrag({ key, drop: { shifts, group: null, result: null } });
      return true;
    };
    const end = (m: PointerEvent | null) => {
      cancelAnimationFrame(edging);
      last = null;
      box?.removeEventListener("scroll", onScroll);
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
      removeEventListener("keydown", giveUp, true);
      const drop = drag()?.drop;
      const [to, here] = [target(), workspace()?.id];
      setDrag(null);
      setTarget(null);
      // The click that ends this comes first, and is not one.
      setTimeout(() => {
        dragged = false;
      });
      if (to && here && m?.type === "pointerup") {
        if (key.startsWith("group ")) void moveGroupTo(key.slice(6), here, to, props.actions);
        else void moveTabs([key], here, to, props.actions);
      } else if (carried) {
        if (m?.type === "pointerup") void carried.drop(m).finally(() => setOut(null));
        else {
          carried.cancel();
          setOut(null);
        }
      } else if (drop && m?.type === "pointerup") move(key, what, drop.result);
    };
    const giveUp = (k: KeyboardEvent) => {
      if (k.key !== "Escape" || !dragged) return;
      k.preventDefault();
      k.stopPropagation();
      end(null);
    };
    // Pulled straight out, the pointer leaves the row before the row has hold of it.
    addEventListener("pointermove", onMove);
    box?.addEventListener("scroll", onScroll);
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
    addEventListener("keydown", giveUp, true);
  };

  /** Arrows, Home and End go through every row, names of groups included. */
  const walk = (e: KeyboardEvent, key: string): boolean => {
    const all = keys();
    const by = e.key === way().on ? 1 : e.key === way().back ? -1 : 0;
    const to = all.indexOf(key) + by;
    if (by && !all[to]) props.onBeyond?.(by);
    else if (by) focusRow(all[to]);
    else if (e.key === "Home") focusRow(all[0]);
    else if (e.key === "End") focusRow(all.at(-1));
    else return false;
    return true;
  };
  const key = (e: KeyboardEvent, tab: Tab) => {
    const by = e.key === way().on ? 1 : e.key === way().back ? -1 : 0;
    if (by && moves(e)) move(tab.id, tabTitle(tab), step(tab, by));
    else if (e.key === "Delete") closeHere(tab);
    else if (!walk(e, tab.id)) return;
    e.preventDefault();
  };
  const groupKey = (e: KeyboardEvent, group: TabGroup) => {
    const by = e.key === way().on ? 1 : e.key === way().back ? -1 : 0;
    const key = `group ${group.id}`;
    if (by && moves(e)) move(key, groupTitle(group), stepGroup(sorted(), group.id, by));
    else if (e.key === "F2") setNaming(group.id);
    else if (!walk(e, key)) return;
    e.preventDefault();
  };
  const close = (tab: Tab) =>
    void attempt("Couldn't close that tab", () => props.actions.closeTab(tab.id));
  /** Closed with the keyboard, which stays in the list on the row that takes its place. */
  const closeHere = (tab: Tab) => {
    const at = keys().indexOf(tab.id);
    close(tab);
    queueMicrotask(() => focusRow(keys()[Math.min(at, keys().length - 1)]));
  };

  const menu = (at: MouseEvent, tab: Tab) => {
    const pin = props.actions.setTabPinned;
    const back = step(tab, -1);
    const on = step(tab, 1);
    const items: MenuItem[] = [
      ...pinTabItem(tab, runtime[tab.id]?.url ?? tab.url, runtime[tab.id]?.favicon, pin),
      ...(tabsOnly() ? [] : [duplicateItem(tab)]),
      ...groupItems(tab),
      ...moveToItems(
        tab.workspaceId,
        (to) => void moveTabs([tab.id], tab.workspaceId, to, props.actions),
      ),
      {
        label: way().less,
        hint: `${chord()}${way().back.slice(5)}`,
        disabled: !back,
        onSelect: () => move(tab.id, tabTitle(tab), back),
      },
      {
        label: way().more,
        hint: `${chord()}${way().on.slice(5)}`,
        disabled: !on,
        onSelect: () => move(tab.id, tabTitle(tab), on),
      },
      ...soundItems(tab, props.actions),
      "separator",
      ...(tabsOnly() && tabs.length < 2
        ? []
        : [
            {
              label: "Move to a new window",
              icon: "popout" as const,
              onSelect: () => void openAside({ kind: "tab", id: tab.id }),
            },
          ]),
      ...(tabsOnly()
        ? [
            {
              label: "Move back to the other tabs",
              icon: "popin" as const,
              onSelect: () => void call("window_send_home", { id: tab.id }).catch(() => {}),
            },
          ]
        : []),
      { label: "Close tab", icon: "close", hint: keysOf("closeTab"), onSelect: () => close(tab) },
      ...(tabs.length > 1 ? closeItems(tab, sorted(), way().after) : []),
    ];
    openMenu(at, tabTitle(tab), items);
  };

  const TabRow = (row: { tab: Tab; i: Accessor<number> }) => {
    const { tab, i } = row;
    const current = () => tab.id === focusedTabId();
    return (
      <li
        class="sb-row"
        data-current={current() ? "" : undefined}
        data-beside={
          !current() &&
          [session.activeTabId, session.splitTabId].includes(tab.id) &&
          session.splitTabId
            ? ""
            : undefined
        }
        data-lifted={drag()?.key === tab.id ? "" : undefined}
        data-carried={out() === tab.id ? "" : undefined}
        data-color={groupById(drag()?.key === tab.id ? drag()?.drop.group : tab.groupId)?.color}
        style={{ transform: shift(i()) }}
      >
        <button
          type="button"
          class="sb-row-main"
          data-tab={tab.id}
          data-line={tab.id}
          aria-current={current() ? "page" : undefined}
          aria-keyshortcuts={`${chord()}${way().back} ${chord()}${way().on} Delete`.replaceAll(
            "Ctrl",
            "Control",
          )}
          tabIndex={current() || (!hasCurrent() && firstTab() === tab.id) ? 0 : -1}
          title={tabTitle(tab)}
          onPointerDown={(e) => startDrag(e, tab.id, tabTitle(tab))}
          onClick={() => !dragged && props.onSelect(tab.id)}
          // In a list that scrolls, Windows would begin to scroll with the wheel's press.
          onMouseDown={(e) => e.button === 1 && e.preventDefault()}
          onAuxClick={(e) => e.button === 1 && close(tab)}
          onContextMenu={(e) => menu(e, tab)}
          onKeyDown={(e) => key(e, tab)}
        >
          <Show
            when={!runtime[tab.id]?.loading}
            fallback={<span class="sb-loading" role="img" aria-label="Loading" />}
          >
            <Show
              when={(runtime[tab.id]?.url ?? tab.url) !== NEW_TAB}
              fallback={<Icon name="browse" />}
            >
              <SiteMark
                url={runtime[tab.id]?.url ?? tab.url}
                title={tab.title}
                icon={runtime[tab.id]?.favicon}
              />
            </Show>
          </Show>
          <span class="sb-label" dir="auto">
            {tabTitle(tab)}
          </span>
          <Show
            when={silent(tab)}
            fallback={
              <Show when={runtime[tab.id]?.audible}>
                <Icon name="sound" size={14} />
              </Show>
            }
          >
            <span class="sb-muted" role="img" aria-label="Muted">
              <Icon name="muted" size={14} />
            </span>
          </Show>
          <Show when={tab.pinned}>
            <span class="sb-pin">
              <Icon name="pin" size={13} />
            </span>
          </Show>
        </button>
        <Show when={!tab.pinned}>
          <IconButton
            icon="close"
            size={13}
            label={`Close ${tabTitle(tab)}`}
            tabIndex={-1}
            onClick={() => close(tab)}
          />
        </Show>
      </li>
    );
  };

  /** The name of a group. A press folds the group away or opens it. */
  const GroupRow = (row: { group: TabGroup; i: Accessor<number> }) => {
    const { group } = row;
    const key = `group ${group.id}`;
    const count = () => sorted().filter((t) => t.groupId === group.id).length;
    return (
      <li
        class="sb-group"
        data-color={group.color}
        data-folded={group.collapsed ? "" : undefined}
        data-lifted={drag()?.key === key ? "" : undefined}
        style={{ transform: shift(row.i()) }}
      >
        <Show
          when={naming() === group.id}
          fallback={
            <button
              type="button"
              class="sb-group-main"
              data-line={key}
              aria-expanded={!group.collapsed}
              aria-label={`Tab group ${groupTitle(group)}`}
              aria-keyshortcuts={`${chord()}${way().back} ${chord()}${way().on} F2`.replaceAll(
                "Ctrl",
                "Control",
              )}
              title={groupTitle(group)}
              tabIndex={!hasCurrent() && !firstTab() && row.i() === 0 ? 0 : -1}
              onPointerDown={(e) => startDrag(e, key, groupTitle(group))}
              onClick={() => {
                if (!dragged) void foldGroup(group.id, !group.collapsed, props.actions);
              }}
              onContextMenu={(e) => openGroupMenu(e, group, way(), props.actions)}
              onKeyDown={(e) => groupKey(e, group)}
            >
              <span class="sb-group-mark" />
              <Show when={group.name || !props.across || group.collapsed}>
                <span class="sb-label" dir="auto">
                  {groupTitle(group)}
                </span>
              </Show>
              <Show when={group.collapsed && group.name}>
                <span class="sb-group-count">{count()}</span>
              </Show>
              <Show when={!props.across}>
                <Icon name="right" size={13} />
              </Show>
            </button>
          }
        >
          <span class="sb-group-mark" />
          <RenameField
            title={group.name}
            label="Name of the tab group"
            placeholder="Name this group"
            empty
            onDone={(name) => {
              setNaming(null);
              if (name !== null) void saveGroup(group.id, { name });
              queueMicrotask(() => focusRow(key));
            }}
          />
        </Show>
      </li>
    );
  };

  return (
    <>
      <ul
        ref={list}
        class="sb-list"
        aria-label="Tabs"
        data-tabs
        data-dragging={drag() ? "" : undefined}
        data-coming={coming() === null ? undefined : ""}
      >
        <For each={keys()}>
          {(key, i) => (
            <Show
              when={tabs.find((t) => t.id === key)}
              fallback={
                <Show when={groupById(key.slice(6))}>
                  {(group) => <GroupRow group={group()} i={i} />}
                </Show>
              }
            >
              {(tab) => <TabRow tab={tab()} i={i} />}
            </Show>
          )}
        </For>
      </ul>
      <p class="ui-hidden" role="status">
        {said()}
      </p>
    </>
  );
}
