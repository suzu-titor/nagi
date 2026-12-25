import {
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
import type { Tab } from "../../lib/contracts";
import { Icon, IconButton, type MenuItem, openMenu, useGlide, useListMotion } from "../../ui";
import { attempt, reorderTabs } from "./data";
import { moveTab, sortTabs, targetIndex } from "./reorder";
import { SiteMark } from "./SiteDialog";
import { keysOf } from "./shortcuts";
import { NEW_TAB } from "./sites";
import { tabTitle } from "./tab-title";
import type { ShellActions } from "./types";
import { arrangement, focusedTabId } from "./view";

const ROW = 32;
/** Between two tabs along the top. */
const GAP = 4;
const DRAG_START = 5;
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
  const [drag, setDrag] = createSignal<{ id: string; by: number; size: number } | null>(null);
  const [said, setSaid] = createSignal("");
  let list!: HTMLUListElement;
  let dragged = false;
  /** The keys that step through the list, and what a move is called. */
  const way = () =>
    props.across
      ? { back: "ArrowLeft", on: "ArrowRight", less: "Move left", more: "Move right" }
      : { back: "ArrowUp", on: "ArrowDown", less: "Move up", more: "Move down" };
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

  const focusRow = (id: string) =>
    list.querySelector<HTMLElement>(`[data-tab="${CSS.escape(id)}"]`)?.focus();
  const move = (tab: Tab, by: number) => {
    const ids = moveTab(sorted(), tab.id, by);
    if (!ids) return;
    void reorderTabs(ids);
    setSaid(`${tabTitle(tab)} moved to position ${ids.indexOf(tab.id) + 1} of ${ids.length}`);
    // Moving a row in the document drops its focus.
    queueMicrotask(() => focusRow(tab.id));
  };

  const shift = (tab: Tab, index: number): string | undefined => {
    const d = drag();
    if (!d) return undefined;
    const move = (px: number) => (props.across ? `translateX(${px}px)` : `translateY(${px}px)`);
    if (d.id === tab.id) return move(d.by);
    const all = sorted();
    const from = all.findIndex((t) => t.id === d.id);
    const to = targetIndex(all, d.id, Math.round(d.by / d.size));
    if (index > from && index <= to) return move(-d.size);
    if (index < from && index >= to) return move(d.size);
    return undefined;
  };

  const startDrag = (e: PointerEvent & { currentTarget: HTMLElement }, tab: Tab) => {
    dragged = false;
    if (e.button !== 0) return;
    const row = e.currentTarget;
    const axis = props.across ? "clientX" : "clientY";
    const from = e[axis];
    // Rows along the top share the width, so one step is as wide as they are now.
    const item = row.parentElement;
    const size = props.across ? (item?.offsetWidth ?? ROW) + GAP : item?.offsetHeight || ROW;
    const onMove = (m: PointerEvent) => {
      const by = m[axis] - from;
      if (!dragged && Math.abs(by) < DRAG_START) return;
      if (!dragged) row.setPointerCapture(m.pointerId);
      dragged = true;
      setDrag({ id: tab.id, by, size });
    };
    const end = (m: PointerEvent) => {
      row.removeEventListener("pointermove", onMove);
      row.removeEventListener("pointerup", end);
      row.removeEventListener("pointercancel", end);
      const d = drag();
      setDrag(null);
      if (d && m.type === "pointerup") move(tab, Math.round(d.by / d.size));
    };
    row.addEventListener("pointermove", onMove);
    row.addEventListener("pointerup", end);
    row.addEventListener("pointercancel", end);
  };

  const key = (e: KeyboardEvent, tab: Tab) => {
    const step = e.key === way().on ? 1 : e.key === way().back ? -1 : 0;
    const all = sorted();
    const at = all.findIndex((t) => t.id === tab.id);
    if (step && moves(e)) move(tab, step);
    else if (step) focusRow(all[Math.min(all.length - 1, Math.max(0, at + step))]?.id ?? "");
    else if (e.key === "Home") focusRow(all[0]?.id ?? "");
    else if (e.key === "End") focusRow(all.at(-1)?.id ?? "");
    else if (e.key === "Delete") close(tab);
    else return;
    e.preventDefault();
  };
  const close = (tab: Tab) =>
    void attempt("Couldn't close that tab", () => props.actions.closeTab(tab.id));

  const menu = (at: MouseEvent, tab: Tab) => {
    const pin = props.actions.setTabPinned;
    const all = sorted();
    const at0 = all.findIndex((t) => t.id === tab.id);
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
      {
        label: way().less,
        hint: `${chord()}${way().back.slice(5)}`,
        disabled: targetIndex(all, tab.id, -1) === at0,
        onSelect: () => move(tab, -1),
      },
      {
        label: way().more,
        hint: `${chord()}${way().on.slice(5)}`,
        disabled: targetIndex(all, tab.id, 1) === at0,
        onSelect: () => move(tab, 1),
      },
      "separator",
      { label: "Close tab", icon: "close", hint: keysOf("closeTab"), onSelect: () => close(tab) },
    ];
    openMenu(at, tabTitle(tab), items);
  };

  return (
    <>
      <ul ref={list} class="sb-list" aria-label="Tabs" data-dragging={drag() ? "" : undefined}>
        <For each={sorted()}>
          {(tab, i) => {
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
                data-lifted={drag()?.id === tab.id ? "" : undefined}
                style={{ transform: shift(tab, i()) }}
              >
                <button
                  type="button"
                  class="sb-row-main"
                  data-tab={tab.id}
                  aria-current={current() ? "page" : undefined}
                  aria-keyshortcuts={`${chord()}${way().back} ${chord()}${way().on} Delete`.replaceAll(
                    "Ctrl",
                    "Control",
                  )}
                  tabIndex={current() || (!focusedTabId() && i() === 0) ? 0 : -1}
                  title={tabTitle(tab)}
                  onPointerDown={(e) => startDrag(e, tab)}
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
                  <Show when={runtime[tab.id]?.audible}>
                    <Icon name="sound" size={14} />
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
          }}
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
    setFull(tabs.length * (NARROWEST + GAP) > strip.clientWidth - BESIDE_TABS);
    // Once the tabs have taken the widths that follow from that.
    requestAnimationFrame(() => setOver(scroller.scrollWidth > scroller.clientWidth + 1));
  };
  onMount(() => {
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
    on([() => tabs.length, focusedTabId, () => arrangement().compactTabs], () =>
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
      style={{ "--tabs": tabs.length || 1 }}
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
        keys={keysOf("newTab")}
        onClick={() => props.onNewTab()}
      />
      <Show when={over()}>
        <IconButton icon="down" label="All tabs" aria-haspopup="menu" onClick={all} />
      </Show>
    </div>
  );
}
