/** The tabs of a project that is not on screen. Choosing one goes there with it. */
import { createMemo, createSignal, For, Show } from "solid-js";
import type { Tab, TabGroup } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { Icon, IconButton, type MenuItem, openMenu, rowsMove } from "../../ui";
import { attempt } from "./data";
import {
  groupsIn,
  iconIn,
  moveGroupTo,
  moveTabs,
  moveToItems,
  refreshPlaces,
  setTarget,
  tabsIn,
  target,
  under,
} from "./places";
import { linesOf } from "./reorder";
import { SiteMark } from "./SiteDialog";
import { NEW_TAB } from "./sites";
import { tabTitle } from "./tab-title";
import type { ShellActions } from "./types";

const DRAG_START = 5;

export function PlaceTabs(props: {
  id: string;
  name: string;
  actions: ShellActions;
  onOpen: (tabId: string) => void;
  /** To the row before or after this list. */
  onStep: (from: HTMLElement, by: 1 | -1) => void;
}) {
  const all = () => tabsIn(props.id);
  const folded = createMemo(
    () => new Set(groupsIn(props.id).flatMap((g) => (g.collapsed ? [g.id] : []))),
  );
  const lines = createMemo(() =>
    linesOf(all(), folded()).map((l) => ("group" in l ? `group ${l.group}` : l.tab)),
  );
  const [held, setHeld] = createSignal<{ key: string; x: number; y: number } | null>(null);
  let dragged = false;

  const close = (tab: Tab) =>
    void attempt("Couldn't close that tab", async () => {
      await call("tab_close", { id: tab.id });
      await refreshPlaces();
    });
  const fold = (group: TabGroup) =>
    void attempt("Couldn't save the tab group", async () => {
      const { id, name, color, collapsed } = group;
      await call("tab_group_save", { id, name, color, collapsed: !collapsed });
      await refreshPlaces();
    });
  const moveTab = (tab: Tab) => (to: string) =>
    void moveTabs([tab.id], props.id, to, props.actions);
  const menu = (e: MouseEvent, tab: Tab) => {
    const items: MenuItem[] = [
      { label: "Open", icon: "browse", onSelect: () => props.onOpen(tab.id) },
      ...moveToItems(props.id, moveTab(tab)),
      "separator",
      { label: "Close tab", icon: "close", onSelect: () => close(tab) },
    ];
    openMenu(e, tabTitle(tab), items);
  };

  /** Lifted, a row follows the pointer until it is let go over another project. */
  const lift = (e: PointerEvent, key: string) => {
    dragged = false;
    if (e.button !== 0) return;
    const move = (m: PointerEvent) => {
      const [x, y] = [m.clientX - e.clientX, m.clientY - e.clientY];
      if (!dragged && Math.hypot(x, y) < DRAG_START) return;
      dragged = true;
      setHeld({ key, x, y });
      setTarget(under(m, "tab", props.id));
    };
    const end = (m: Event) => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
      removeEventListener("keydown", giveUp, true);
      const to = target();
      setHeld(null);
      setTarget(null);
      // The click that ends this comes first, and is not one.
      setTimeout(() => {
        dragged = false;
      });
      if (!to || m.type !== "pointerup") return;
      if (key.startsWith("group ")) void moveGroupTo(key.slice(6), props.id, to, props.actions);
      else void moveTabs([key], props.id, to, props.actions);
    };
    const giveUp = (k: KeyboardEvent) => {
      if (k.key !== "Escape" || !dragged) return;
      k.preventDefault();
      k.stopPropagation();
      end(k);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
    addEventListener("keydown", giveUp, true);
  };
  const place = (key: string) => {
    const now = held();
    return now?.key === key ? `translate(${now.x}px, ${now.y}px)` : undefined;
  };
  const step = (e: KeyboardEvent & { currentTarget: HTMLElement }) => {
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!by || e.altKey || e.ctrlKey) return false;
    e.preventDefault();
    props.onStep(e.currentTarget, by);
    return true;
  };

  const TabRow = (row: { tab: Tab }) => (
    <li
      class="sb-row"
      data-lifted={held()?.key === row.tab.id ? "" : undefined}
      data-color={groupsIn(props.id).find((g) => g.id === row.tab.groupId)?.color}
      style={{ transform: place(row.tab.id) }}
    >
      <button
        type="button"
        class="sb-row-main"
        data-line={row.tab.id}
        tabIndex={-1}
        title={tabTitle(row.tab)}
        onPointerDown={(e) => lift(e, row.tab.id)}
        onClick={() => !dragged && props.onOpen(row.tab.id)}
        onMouseDown={(e) => e.button === 1 && e.preventDefault()}
        onAuxClick={(e) => e.button === 1 && close(row.tab)}
        onContextMenu={(e) => menu(e, row.tab)}
        onKeyDown={(e) => {
          if (step(e) || e.key !== "Delete") return;
          e.preventDefault();
          close(row.tab);
        }}
      >
        <Show when={row.tab.url !== NEW_TAB} fallback={<Icon name="browse" />}>
          <SiteMark url={row.tab.url} title={row.tab.title} icon={iconIn(row.tab)} />
        </Show>
        <span class="sb-label" dir="auto">
          {tabTitle(row.tab)}
        </span>
        <Show when={row.tab.pinned}>
          <span class="sb-pin">
            <Icon name="pin" size={13} />
          </span>
        </Show>
      </button>
      <IconButton
        icon="close"
        size={13}
        label={`Close ${tabTitle(row.tab)}`}
        tabIndex={-1}
        onClick={() => close(row.tab)}
      />
    </li>
  );
  const GroupRow = (row: { group: TabGroup }) => {
    const count = () => all().filter((t) => t.groupId === row.group.id).length;
    const title = () => row.group.name || (count() === 1 ? "1 tab" : `${count()} tabs`);
    const key = () => `group ${row.group.id}`;
    return (
      <li
        class="sb-group"
        data-color={row.group.color}
        data-folded={row.group.collapsed ? "" : undefined}
        data-lifted={held()?.key === key() ? "" : undefined}
        style={{ transform: place(key()) }}
      >
        <button
          type="button"
          class="sb-group-main"
          data-line={key()}
          aria-expanded={!row.group.collapsed}
          aria-label={`Tab group ${title()}`}
          tabIndex={-1}
          onPointerDown={(e) => lift(e, key())}
          onClick={() => !dragged && fold(row.group)}
          onContextMenu={(e) =>
            openMenu(e, `Tab group ${title()}`, [
              ...moveToItems(
                props.id,
                (to) => void moveGroupTo(row.group.id, props.id, to, props.actions),
              ),
            ])
          }
          onKeyDown={step}
        >
          <span class="sb-group-mark" />
          <span class="sb-label" dir="auto">
            {title()}
          </span>
          <Show when={row.group.collapsed && row.group.name}>
            <span class="sb-group-count">{count()}</span>
          </Show>
          <Icon name="right" size={13} />
        </button>
      </li>
    );
  };
  return (
    <ul
      ref={rowsMove}
      class="sb-list"
      aria-label={`Tabs in ${props.name}`}
      data-dragging={held() ? "" : undefined}
    >
      <For each={lines()}>
        {(key) => (
          <Show
            when={all().find((t) => t.id === key)}
            fallback={
              <Show when={groupsIn(props.id).find((g) => `group ${g.id}` === key)}>
                {(group) => <GroupRow group={group()} />}
              </Show>
            }
          >
            {(tab) => <TabRow tab={tab()} />}
          </Show>
        )}
      </For>
    </ul>
  );
}
