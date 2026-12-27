import {
  type Accessor,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { runtime, session, tabs } from "../../lib/app-state";
import type { Tab, TabGroup } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { tabsOnly } from "../../lib/windows";
import { Icon, IconButton, type MenuItem, openMenu, useGlide, useListMotion } from "../../ui";
import { closeItems, duplicateItem } from "../browser/trail";
import { newTabMenu } from "../incognito/open";
import { type Carry, openAside } from "../windows/carry";
import { arrivals, carryTab, tabOver } from "../windows/tab";
import { attempt } from "./data";
import { tileItem } from "./PinnedTiles";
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
  shownTabs,
} from "./tab-groups";
import { silent, soundItems } from "./tab-sound";
import { tabTitle } from "./tab-title";
import type { ShellActions } from "./types";
import { arrangement, focusedTabId } from "./view";
import { movesWindow } from "./window-frame";

/** Between two tabs along the top. */
const GAP = 4;
const DRAG_START = 5;
/** This far beside the list a tab comes out of the window. */
const TEAR = 30;
/** The least a tab along the top keeps its title in, as arrangement.css draws it. */
const NARROWEST = 120;
/** The strip's own padding and the two buttons after the tabs. */
const BESIDE_TABS = 18 + 2 * 34;

/** The project's tabs: down the sidebar, or with `across` along the top. */
export function TabList(props: {
  onSelect: (id: string) => void;
  actions: ShellActions;
  across?: boolean;
}) {
  const sorted = createMemo(() => sortTabs(tabs));
  const lines = createMemo(() => linesOf(sorted(), foldedGroups()));
  // What <For> goes by, so that a row stays itself while the list around it changes.
  const keys = createMemo(() => lines().map((l) => ("group" in l ? `group ${l.group}` : l.tab)));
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
  useListMotion(() => list);
  // The strip along the top does this itself, once it knows its own width.
  createEffect(
    on([() => tabs.length, focusedTabId], () => {
      if (props.across) return;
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
  const step = (tab: Tab, by: 1 | -1) => stepTab(sorted(), tab.id, by, foldedGroups());

  /** The tab that is out of the window now, under the pointer. */
  const [out, setOut] = createSignal<string | null>(null);
  const extentsNow = (): Extent[] =>
    [...list.children].map((li) => {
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
        : rest.find((t) => t.groupId === line.group)?.id;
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
    const from = e[axis];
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
      const by = m[axis] - from;
      const tab = tabs.find((t) => t.id === key);
      const pulled = tab ? beside(m) : 0;
      if (!dragged && Math.abs(by) < DRAG_START && pulled <= 0) return;
      if (!dragged) {
        row.setPointerCapture(m.pointerId);
        // Where every row is now. While they move aside, this stays the measure.
        extents = extentsNow();
      }
      dragged = true;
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
    const end = (m: PointerEvent | null) => {
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
      removeEventListener("keydown", giveUp, true);
      const drop = drag()?.drop;
      setDrag(null);
      if (carried) {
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
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
    addEventListener("keydown", giveUp, true);
  };

  /** Arrows, Home and End go through every row, names of groups included. */
  const walk = (e: KeyboardEvent, key: string): boolean => {
    const all = keys();
    const by = e.key === way().on ? 1 : e.key === way().back ? -1 : 0;
    if (by) focusRow(all[Math.min(all.length - 1, Math.max(0, all.indexOf(key) + by))]);
    else if (e.key === "Home") focusRow(all[0]);
    else if (e.key === "End") focusRow(all.at(-1));
    else return false;
    return true;
  };
  const key = (e: KeyboardEvent, tab: Tab) => {
    const by = e.key === way().on ? 1 : e.key === way().back ? -1 : 0;
    if (by && moves(e)) move(tab.id, tabTitle(tab), step(tab, by));
    else if (e.key === "Delete") close(tab);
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

  const menu = (at: MouseEvent, tab: Tab) => {
    const pin = props.actions.setTabPinned;
    const back = step(tab, -1);
    const on = step(tab, 1);
    const items: MenuItem[] = [
      ...(pin
        ? [
            {
              label: tab.pinned ? "Unpin tab" : "Pin tab",
              icon: "pin" as const,
              onSelect: () =>
                void attempt("Couldn't change that tab", () => pin(tab.id, !tab.pinned)),
            },
          ]
        : []),
      ...(tabsOnly() ? [] : tileItem(runtime[tab.id]?.url ?? tab.url, runtime[tab.id]?.favicon)),
      ...(tabsOnly() ? [] : [duplicateItem(tab)]),
      ...groupItems(tab),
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
          tabIndex={current() || (!focusedTabId() && sorted()[0]?.id === tab.id) ? 0 : -1}
          title={tabTitle(tab)}
          onPointerDown={(e) => startDrag(e, tab.id, tabTitle(tab))}
          onClick={() => !dragged && props.onSelect(tab.id)}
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
              tabIndex={-1}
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

/**
 * Tabs along the top, under the bar. They share the width down to a readable size, then the
 * strip scrolls and a list of them all appears at its end.
 */
export function TabStrip(props: {
  onSelect: (id: string) => void;
  onNewTab: () => void;
  actions: ShellActions;
}) {
  let strip!: HTMLDivElement;
  let scroller!: HTMLDivElement;
  const [over, setOver] = createSignal(false);
  /** No room left to show every title, so compact tabs go down to their icons. */
  const [full, setFull] = createSignal(false);
  const measure = () => {
    setFull(shownTabs().length * (NARROWEST + GAP) > strip.clientWidth - BESIDE_TABS);
    // Once the tabs have taken the widths that follow from that.
    requestAnimationFrame(() => setOver(scroller.scrollWidth > scroller.clientWidth + 1));
  };
  onMount(() => {
    movesWindow(strip);
    const watcher = new ResizeObserver(measure);
    watcher.observe(strip);
    watcher.observe(scroller);
    onCleanup(() => watcher.disconnect());
  });
  const reveal = () =>
    scroller.querySelector("[aria-current]")?.scrollIntoView?.({
      block: "nearest",
      inline: "nearest",
    });
  createEffect(
    on([() => shownTabs().length, focusedTabId, () => arrangement().compactTabs], () =>
      queueMicrotask(() => {
        measure();
        reveal();
      }),
    ),
  );
  const all = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(
      e.currentTarget,
      "All tabs",
      sortTabs(tabs).map((tab) => ({
        label: tabTitle(tab),
        checked: tab.id === focusedTabId(),
        onSelect: () => {
          props.onSelect(tab.id);
          // Choosing the current tab changes nothing, but it may be scrolled out of sight.
          queueMicrotask(reveal);
        },
      })),
      "end",
    );
  return (
    <div
      ref={strip}
      class="sh-strip"
      data-region="tabs"
      data-full={full() ? "" : undefined}
      data-over={over() ? "" : undefined}
      style={{ "--tabs": shownTabs().length || 1 }}
    >
      <div
        ref={scroller}
        class="sh-strip-scroll"
        // A wheel over the strip moves along it.
        onWheel={(e) => {
          e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        <TabList across onSelect={props.onSelect} actions={props.actions} />
      </div>
      <IconButton
        icon="plus"
        label="New tab"
        onContextMenu={(e) => newTabMenu(e, props.onNewTab)}
        keys={keysOf("newTab")}
        onClick={() => props.onNewTab()}
      />
      <Show when={over()}>
        <IconButton icon="down" label="All tabs" aria-haspopup="menu" onClick={all} />
      </Show>
    </div>
  );
}
