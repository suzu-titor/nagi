import { createEffect, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { tabs } from "../../lib/app-state";
import { IconButton, openMenu } from "../../ui";
import { newTabMenu } from "../incognito/open";
import { ProjectChip } from "./ProjectHead";
import { sortTabs } from "./reorder";
import { keysOf } from "./shortcuts";
import { GAP, NARROWEST, TabList } from "./TabList";
import { shownTabs } from "./tab-groups";
import { tabTitle } from "./tab-title";
import type { ShellActions } from "./types";
import { arrangement, focusedTabId } from "./view";
import { movesWindow } from "./window-frame";

/** The strip's own padding and the two buttons after the tabs. */
const BESIDE_TABS = 18 + 2 * 34;

/**
 * Tabs along the top, under the bar. They share the width down to a readable size, then the
 * strip scrolls and a list of them all appears at its end.
 */
export function TabStrip(props: {
  onSelect: (id: string) => void;
  onNewTab: () => void;
  onTrust: () => void;
  actions: ShellActions;
}) {
  let strip!: HTMLDivElement;
  let scroller!: HTMLDivElement;
  const [over, setOver] = createSignal(false);
  /** No room left to show every title, so compact tabs go down to their icons. */
  const [full, setFull] = createSignal(false);
  /** What the project's name takes at the start. */
  const chip = () => (strip.querySelector<HTMLElement>(".pj-chip")?.offsetWidth ?? -GAP) + GAP;
  /**
   * The room the tabs take where they belong. What the scroller says counts in tabs that are still
   * sliding to their places after one was closed.
   */
  const needed = () => {
    const rows = scroller.querySelectorAll<HTMLElement>(".sb-list > :not([data-leaving])");
    const [first, last] = [rows[0], rows[rows.length - 1]];
    return first && last ? last.offsetLeft + last.offsetWidth - first.offsetLeft : 0;
  };
  const measure = () => {
    setFull(shownTabs().length * (NARROWEST + GAP) > strip.clientWidth - BESIDE_TABS - chip());
    // Once the tabs have taken the widths that follow from that.
    requestAnimationFrame(() => setOver(needed() > scroller.clientWidth + 1));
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
    on(
      [() => shownTabs().length, focusedTabId, () => arrangement().compactTabs],
      ([count, id], before) =>
        queueMicrotask(() => {
          measure();
          // One closed elsewhere in the strip is no reason to leave the place looked at.
          if (!before || before[1] !== id || count > before[0]) reveal();
        }),
    ),
  );
  // The button for all of them takes its room from the tabs, the one in use among them.
  createEffect(on(over, (now) => now && queueMicrotask(reveal), { defer: true }));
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
      <ProjectChip actions={props.actions} onTrust={props.onTrust} />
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
