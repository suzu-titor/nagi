import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { runtime, session, settings, tabs } from "../../lib/app-state";
import type { Shortcut, Tab } from "../../lib/contracts";
import { tabsOnly } from "../../lib/windows";
import { type MenuItem, openMenu, play } from "../../ui";
import { attempt, putSite, removeSite, saveSettings } from "./data";
import { sortTabs } from "./reorder";
import { SiteDialog, type SiteEdit, SiteMark } from "./SiteDialog";
import { keysOf } from "./shortcuts";
import { iconOf, keepIcon } from "./site-icons";
import { siteName, tileTabs } from "./sites";
import { linkTile, tileOf } from "./tile-tabs";
import type { ShellActions } from "./types";
import { focusedTabId } from "./view";

const pinned = () => settings()?.pinnedSites ?? [];
const pinOf = (url: string) => pinned().find((s) => siteName(s.url) === siteName(url));
const tabUrl = (tab: Tab) => runtime[tab.id]?.url ?? tab.url;

/** Tile id -> tab id for the open project's pinned tabs that stand behind a tile now. */
export const tiledNow = () => tileTabs(sortTabs(tabs), pinned(), tabUrl, tileOf);
export const hiddenByTiles = (): ReadonlySet<string> => new Set(tiledNow().values());

function pinTab(
  tab: Tab,
  url: string,
  icon: string | null | undefined,
  setTabPinned: ShellActions["setTabPinned"],
): void {
  const before = pinned();
  const hadSettings = settings() !== null;
  // The site, and not the one page of it that is open now.
  const site: Shortcut = {
    id: crypto.randomUUID(),
    url: `${new URL(url).origin}/`,
    title: siteName(url),
  };
  void attempt("Couldn't change that tab", async () => {
    const saved = putSite("pinnedSites", site);
    linkTile(tab.id, site.id);
    keepIcon(url, icon);
    try {
      await setTabPinned(tab.id, true);
    } catch (cause) {
      if (hadSettings) void saveSettings({ pinnedSites: before });
      throw cause;
    }
    await saved;
  });
}

function unpinTabs(
  tabIds: readonly string[],
  site: Shortcut | undefined,
  setTabPinned: ShellActions["setTabPinned"],
): void {
  const toUnpin = [...new Set(tabIds)].filter((id) => tabs.some((t) => t.id === id && t.pinned));
  const linked = new Map(toUnpin.map((id) => [id, tileOf(id)]));
  const restore = toUnpin.length
    ? () =>
        void attempt("Couldn't change that tab", async () => {
          for (const id of toUnpin) {
            if (!tabs.some((t) => t.id === id)) continue;
            linkTile(id, linked.get(id) ?? null);
            await setTabPinned(id, true);
          }
        })
    : undefined;
  if (!site) {
    if (toUnpin.length) {
      void attempt("Couldn't change that tab", async () => {
        for (const id of toUnpin) {
          linkTile(id, null);
          await setTabPinned(id, false);
        }
      });
    }
    return;
  }
  if (!toUnpin.length) {
    removeSite("pinnedSites", site, { message: `Unpinned ${site.title}` });
    return;
  }
  void attempt("Couldn't change that tab", async () => {
    for (const id of toUnpin) {
      linkTile(id, null);
      await setTabPinned(id, false);
    }
    removeSite("pinnedSites", site, { message: `Unpinned ${site.title}`, onUndo: restore });
  });
}

/** In the menu of a tab: pin it as a tile at the top of the sidebar, or unpin it again. */
export function pinTabItem(
  tab: Tab,
  url: string,
  icon: string | null | undefined,
  setTabPinned: ShellActions["setTabPinned"] | undefined,
): MenuItem[] {
  if (tabsOnly() || !setTabPinned) return [];
  const web = /^https?:/.test(url);
  // The site it was pinned as, wherever it has gone since.
  const own = pinned().find((s) => s.id === tileOf(tab.id));
  const tile = own ?? (web ? pinOf(url) : undefined);
  if (tab.pinned || tile) {
    const ids = [tab.pinned ? tab.id : null, tile ? (tiledNow().get(tile.id) ?? null) : null];
    return [
      {
        label: "Unpin tab",
        icon: "pin",
        onSelect: () =>
          unpinTabs(
            ids.filter((id): id is string => id !== null),
            tile,
            setTabPinned,
          ),
      },
    ];
  }
  if (!web) return [];
  return [
    {
      label: "Pin tab",
      icon: "pin",
      onSelect: () => pinTab(tab, url, icon, setTabPinned),
    },
  ];
}

/** The sites that are always at hand, as a row of equal tiles over the tabs. */
export function PinnedTiles(props: { onOpen: (site: Shortcut) => void; actions: ShellActions }) {
  const [edit, setEdit] = createSignal<SiteEdit | null>(null);
  const bySite = createMemo(tiledNow);
  const known = new Set(pinned().map((s) => s.id));
  let initialized = settings() !== null;

  createEffect(() => {
    const now = settings();
    if (!now) return;
    const ids = new Set(now.pinnedSites.map((s) => s.id));
    if (!initialized) {
      for (const id of ids) known.add(id);
      initialized = true;
      return;
    }
    for (const id of known) if (!ids.has(id)) known.delete(id);
  });
  const enter = (site: Shortcut, el: HTMLLIElement) => {
    const fresh = initialized && !known.has(site.id);
    known.add(site.id);
    if (!fresh) return;
    // Wait until the list item is attached, then bring it in softly (fade only with reduced motion).
    queueMicrotask(() => {
      if (!el.isConnected) return;
      play(
        el,
        [
          { opacity: 0, scale: "0.94", translate: "0 4px" },
          { opacity: 1, scale: "1", translate: "0 0" },
        ],
        "--t-tab",
      );
    });
  };
  // One that is open when its tile is made has its icon already.
  createEffect(() => {
    for (const site of pinned()) keepIcon(site.url, iconOf(site.url));
  });
  const move = (site: Shortcut, by: number) => {
    const all = pinned().filter((s) => s.id !== site.id);
    all.splice(pinned().findIndex((s) => s.id === site.id) + by, 0, site);
    void saveSettings({ pinnedSites: all });
  };
  const menu = (at: MouseEvent, site: Shortcut) => {
    const i = pinned().findIndex((s) => s.id === site.id);
    const open = bySite().get(site.id);
    openMenu(at, site.title, [
      { label: "Edit", icon: "edit", onSelect: () => setEdit({ list: "pinnedSites", site }) },
      ...(pinned().length > 1
        ? [
            { label: "Move left", disabled: i === 0, onSelect: () => move(site, -1) },
            {
              label: "Move right",
              disabled: i === pinned().length - 1,
              onSelect: () => move(site, 1),
            },
          ]
        : []),
      {
        label: "Pin another site…",
        icon: "plus",
        onSelect: () => setEdit({ list: "pinnedSites" }),
      },
      "separator",
      ...(open
        ? [
            {
              label: "Close tab",
              icon: "close" as const,
              hint: open === focusedTabId() ? keysOf("closeTab") : undefined,
              onSelect: () =>
                void attempt("Couldn't close that tab", () => props.actions.closeTab(open)),
            },
          ]
        : []),
      {
        label: "Unpin",
        icon: "pin",
        onSelect: () => unpinTabs(open ? [open] : [], site, props.actions.setTabPinned),
      },
    ]);
  };
  return (
    <>
      <Show when={pinned().length > 0}>
        <ul class="sb-tiles" aria-label="Pinned sites">
          <For each={pinned()}>
            {(site) => {
              const tabId = () => bySite().get(site.id);
              const current = () => !!tabId() && tabId() === focusedTabId();
              const beside = () =>
                !!tabId() &&
                !current() &&
                [session.activeTabId, session.splitTabId].includes(tabId() as string) &&
                !!session.splitTabId;
              return (
                <li ref={(el) => enter(site, el)}>
                  <button
                    type="button"
                    class="sb-tile"
                    title={site.title}
                    aria-label={site.title}
                    aria-current={current() ? "page" : undefined}
                    data-beside={beside() ? "" : undefined}
                    onClick={() => props.onOpen(site)}
                    onContextMenu={(e) => menu(e, site)}
                  >
                    <SiteMark url={site.url} title={site.title} icon={iconOf(site.url)} />
                  </button>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
      <SiteDialog edit={edit()} onClose={() => setEdit(null)} />
    </>
  );
}
