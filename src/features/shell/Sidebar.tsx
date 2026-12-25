import { type Component, createSignal, For, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { session, settings } from "../../lib/app-state";
import type { Layout, Shortcut } from "../../lib/contracts";
import { Icon, IconButton, openMenu, play, Segmented } from "../../ui";
import { removeSite } from "./data";
import { LAYOUTS } from "./layouts";
import { ProjectHead } from "./ProjectHead";
import { waitingModes } from "./rail";
import { SiteDialog, type SiteEdit, SiteMark } from "./SiteDialog";
import { keysOf } from "./shortcuts";
import { TabList } from "./TabList";
import type { ShellActions } from "./types";

function Section(props: {
  title: string;
  open?: boolean;
  grow?: boolean;
  action?: JSX.Element;
  children: JSX.Element;
}) {
  const [open, setOpen] = createSignal(props.open ?? true);
  let body: HTMLDivElement | undefined;
  const toggle = () => {
    setOpen((v) => !v);
    if (body?.isConnected) play(body, [{ opacity: 0 }, { opacity: 1 }], "--t-tab");
  };
  return (
    <section class="sb-section" data-grow={props.grow && open() ? "" : undefined}>
      <header>
        <button type="button" aria-expanded={open()} onClick={toggle}>
          {props.title}
          <Icon name={open() ? "down" : "right"} size={12} />
        </button>
        {props.action}
      </header>
      <Show when={open()}>
        <div ref={body} class="sb-section-body">
          {props.children}
        </div>
      </Show>
    </section>
  );
}

export function Sidebar(props: {
  width: number | null;
  /** The tabs are along the top, not here. */
  tabsAbove?: boolean;
  actions: ShellActions;
  onSelectTab: (id: string) => void;
  onNewTab: () => void;
  onOpenSite: (site: Shortcut) => void;
  onLayout: (layout: Layout) => void;
  onTrust: () => void;
  onOpenProject: () => void;
  /** Research's own list, above the tabs or in their place. */
  research?: Component;
}) {
  const [edit, setEdit] = createSignal<SiteEdit | null>(null);
  const readingList = () =>
    !!props.research && session.research.id !== null && session.research.list !== "tabs";
  const siteMenu = (at: MouseEvent, site: Shortcut) =>
    openMenu(at, site.title, [
      { label: "Edit", icon: "edit", onSelect: () => setEdit({ list: "pinnedSites", site }) },
      {
        label: "Remove from sidebar",
        icon: "trash",
        onSelect: () => removeSite("pinnedSites", site),
      },
    ]);

  return (
    <nav
      id="nagi-rail"
      class="sb"
      aria-label="Project"
      data-region="rail"
      style={props.width === null ? undefined : { width: `${props.width}px` }}
    >
      <ProjectHead
        actions={props.actions}
        onTrust={props.onTrust}
        onOpenProject={props.onOpenProject}
      />

      <Show when={props.research}>{(list) => <Dynamic component={list()} />}</Show>
      <div class="sb-scroll" hidden={readingList()}>
        <Show when={!props.tabsAbove}>
          <Section
            title="Tabs"
            grow
            action={
              <IconButton
                icon="plus"
                label="New tab"
                keys={keysOf("newTab")}
                onClick={() => props.onNewTab()}
              />
            }
          >
            <TabList onSelect={props.onSelectTab} actions={props.actions} />
          </Section>
        </Show>
        <Section
          title="Pinned sites"
          action={
            <IconButton
              icon="plus"
              label="Pin a site"
              onClick={() => setEdit({ list: "pinnedSites" })}
            />
          }
        >
          <ul class="sb-list" aria-label="Pinned sites">
            <For
              each={settings()?.pinnedSites}
              fallback={<li class="sb-empty">Pin a site to keep it here in every project.</li>}
            >
              {(site) => (
                <li class="sb-row">
                  <button
                    type="button"
                    class="sb-row-main"
                    title={site.url}
                    onClick={() => props.onOpenSite(site)}
                    onContextMenu={(e) => siteMenu(e, site)}
                  >
                    <SiteMark url={site.url} title={site.title} />
                    <span class="sb-label" dir="auto">
                      {site.title}
                    </span>
                  </button>
                  <IconButton
                    icon="more"
                    size={14}
                    label={`Change ${site.title}`}
                    aria-haspopup="menu"
                    onClick={(e) => siteMenu(e, site)}
                  />
                </li>
              )}
            </For>
          </ul>
        </Section>
      </div>

      <div class="sb-foot">
        <Segmented
          look="float"
          label="Layout"
          value={session.layout}
          options={LAYOUTS.map(({ value, label }) => ({ value, label }))}
          marks={waitingModes()}
          onChange={props.onLayout}
        />
      </div>
      <SiteDialog edit={edit()} onClose={() => setEdit(null)} />
    </nav>
  );
}
