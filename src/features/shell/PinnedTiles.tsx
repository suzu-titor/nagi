import { createEffect, createSignal, For, Show } from "solid-js";
import { runtime, session, settings, tabs } from "../../lib/app-state";
import type { Shortcut } from "../../lib/contracts";
import { type MenuItem, openMenu } from "../../ui";
import { putSite, removeSite, saveSettings } from "./data";
import { SiteDialog, type SiteEdit, SiteMark } from "./SiteDialog";
import { iconOf, keepIcon } from "./site-icons";
import { siteName } from "./sites";

const pinned = () => settings()?.pinnedSites ?? [];
const pinOf = (url: string) => pinned().find((s) => siteName(s.url) === siteName(url));

/** In the menu of a tab: its site among the tiles, or not any more. */
export function tileItem(url: string, icon?: string | null): MenuItem[] {
  if (!/^https?:/.test(url)) return [];
  const tile = pinOf(url);
  if (tile)
    return [
      { label: "Remove tile", icon: "apps", onSelect: () => removeSite("pinnedSites", tile) },
    ];
  return [
    {
      label: "Add site as a tile",
      icon: "apps",
      onSelect: () =>
        // The site, and not the one page of it that is open now.
        void putSite("pinnedSites", {
          ...{ id: crypto.randomUUID(), url: `${new URL(url).origin}/`, title: siteName(url) },
        }).then(() => keepIcon(url, icon)),
    },
  ];
}

/** The sites that are always at hand, as a row of equal tiles over the tabs. */
export function PinnedTiles(props: { onOpen: (site: Shortcut) => void }) {
  const [edit, setEdit] = createSignal<SiteEdit | null>(null);
  const here = () => {
    const id = session.activeTabId;
    const url = id ? (runtime[id]?.url ?? tabs.find((t) => t.id === id)?.url) : undefined;
    return url ? siteName(url) : "";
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
      { label: "Remove tile", icon: "trash", onSelect: () => removeSite("pinnedSites", site) },
    ]);
  };
  return (
    <>
      <Show when={pinned().length > 0}>
        <ul class="sb-tiles" aria-label="Pinned sites">
          <For each={pinned()}>
            {(site) => (
              <li>
                <button
                  type="button"
                  class="sb-tile"
                  title={site.title}
                  aria-label={site.title}
                  aria-current={here() === siteName(site.url) ? "page" : undefined}
                  onClick={() => props.onOpen(site)}
                  onContextMenu={(e) => menu(e, site)}
                >
                  <SiteMark url={site.url} title={site.title} icon={iconOf(site.url)} />
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <SiteDialog edit={edit()} onClose={() => setEdit(null)} />
    </>
  );
}
