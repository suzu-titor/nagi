import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { runtime, session, settings, tabs, workspace, workspaces } from "../../lib/app-state";
import type { Layout, Shortcut, Tab } from "../../lib/contracts";
import { Icon, IconButton, type MenuItem, openMenu, Segmented } from "../../ui";
import { attempt, pickFolder, removeSite, reorderTabs, setTrusted } from "./data";
import { moveTab, sortTabs, targetIndex } from "./reorder";
import { SiteDialog, type SiteEdit, SiteMark } from "./SiteDialog";
import { NEW_TAB, siteName } from "./sites";
import type { ShellActions } from "./types";
import { focusedTabId } from "./view";

const ROW = 32;
const DRAG_START = 5;

export const LAYOUTS = [
  { value: "browse", label: "Browse", icon: "browse" },
  { value: "research", label: "Research", icon: "research" },
  { value: "build", label: "Build", icon: "build" },
] as const;

export const tabTitle = (tab: Tab) => {
  const live = runtime[tab.id];
  const url = live?.url ?? tab.url;
  if (url === NEW_TAB) return "New tab";
  // A failed page would otherwise show the engine's own error title.
  if (live?.error) return siteName(url);
  return live?.title || tab.title || siteName(url);
};

function Section(props: {
  title: string;
  open?: boolean;
  grow?: boolean;
  action?: JSX.Element;
  children: JSX.Element;
}) {
  const [open, setOpen] = createSignal(props.open ?? true);
  return (
    <section class="sb-section" data-grow={props.grow && open() ? "" : undefined}>
      <header>
        <button type="button" aria-expanded={open()} onClick={() => setOpen((v) => !v)}>
          {props.title}
          <Icon name={open() ? "down" : "right"} size={12} />
        </button>
        {props.action}
      </header>
      <Show when={open()}>
        <div class="sb-section-body">{props.children}</div>
      </Show>
    </section>
  );
}

function TabList(props: { onSelect: (id: string) => void; actions: ShellActions }) {
  const sorted = createMemo(() => sortTabs(tabs));
  const [drag, setDrag] = createSignal<{ id: string; dy: number } | null>(null);
  const [said, setSaid] = createSignal("");
  let list!: HTMLUListElement;
  let dragged = false;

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
    if (d.id === tab.id) return `translateY(${d.dy}px)`;
    const all = sorted();
    const from = all.findIndex((t) => t.id === d.id);
    const to = targetIndex(all, d.id, Math.round(d.dy / ROW));
    if (index > from && index <= to) return `translateY(${-ROW}px)`;
    if (index < from && index >= to) return `translateY(${ROW}px)`;
    return undefined;
  };

  const startDrag = (e: PointerEvent & { currentTarget: HTMLElement }, tab: Tab) => {
    dragged = false;
    if (e.button !== 0) return;
    const row = e.currentTarget;
    const from = e.clientY;
    const onMove = (m: PointerEvent) => {
      const dy = m.clientY - from;
      if (!dragged && Math.abs(dy) < DRAG_START) return;
      if (!dragged) row.setPointerCapture(m.pointerId);
      dragged = true;
      setDrag({ id: tab.id, dy });
    };
    const end = (m: PointerEvent) => {
      row.removeEventListener("pointermove", onMove);
      row.removeEventListener("pointerup", end);
      row.removeEventListener("pointercancel", end);
      const d = drag();
      setDrag(null);
      if (d && m.type === "pointerup") move(tab, Math.round(d.dy / ROW));
    };
    row.addEventListener("pointermove", onMove);
    row.addEventListener("pointerup", end);
    row.addEventListener("pointercancel", end);
  };

  const key = (e: KeyboardEvent, tab: Tab) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    const all = sorted();
    const at = all.findIndex((t) => t.id === tab.id);
    if (step && e.altKey) move(tab, step);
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
        label: "Move up",
        hint: "Alt+Up",
        disabled: targetIndex(all, tab.id, -1) === at0,
        onSelect: () => move(tab, -1),
      },
      {
        label: "Move down",
        hint: "Alt+Down",
        disabled: targetIndex(all, tab.id, 1) === at0,
        onSelect: () => move(tab, 1),
      },
      "separator",
      { label: "Close tab", icon: "close", hint: "Ctrl+W", onSelect: () => close(tab) },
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
                  aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Delete"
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
                  <span class="sb-label">{tabTitle(tab)}</span>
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

export function Sidebar(props: {
  width: number | null;
  actions: ShellActions;
  files: JSX.Element;
  onSelectTab: (id: string) => void;
  onNewTab: () => void;
  onOpenSite: (site: Shortcut) => void;
  onLayout: (layout: Layout) => void;
  onTrust: () => void;
}) {
  const [edit, setEdit] = createSignal<SiteEdit | null>(null);
  const others = () =>
    workspaces()
      .filter((w) => w.id !== workspace()?.id)
      .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
      .slice(0, 8);

  const switcher = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const here = workspace();
    if (!here) return;
    const go = (target = here) =>
      void attempt(`Couldn't open ${target.name}`, () => props.actions.openWorkspace(target));
    openMenu(e.currentTarget, "Projects", [
      ...(others().length > 0
        ? [
            { heading: "Switch to" },
            ...others().map((w) => ({ label: w.name, onSelect: () => go(w) })),
            "separator" as const,
          ]
        : []),
      {
        label: "Open folder…",
        icon: "folder",
        onSelect: async () => {
          const picked = await pickFolder();
          if (picked) go(picked);
        },
      },
      ...(here.path
        ? [
            here.trusted
              ? {
                  label: "Stop trusting this project",
                  icon: "shield" as const,
                  onSelect: () => void setTrusted(here, false),
                }
              : {
                  label: "Trust this project…",
                  icon: "shield" as const,
                  onSelect: () => props.onTrust(),
                },
          ]
        : []),
      {
        label: "Close project",
        icon: "home",
        onSelect: () =>
          void attempt("Couldn't close the project", () => props.actions.closeWorkspace()),
      },
    ]);
  };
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
      <button type="button" class="sb-project" aria-haspopup="menu" onClick={switcher}>
        <span class="sb-label">{workspace()?.name}</span>
        <Icon name="down" size={14} />
      </button>

      <div class="sb-scroll">
        <Section
          title="Tabs"
          grow={session.layout !== "build"}
          action={
            <IconButton
              icon="plus"
              label="New tab"
              keys="Ctrl+T"
              onClick={() => props.onNewTab()}
            />
          }
        >
          <TabList onSelect={props.onSelectTab} actions={props.actions} />
        </Section>
        <Show when={session.layout === "build"}>
          <Section title="Files" grow>
            {props.files}
          </Section>
        </Show>
        <Section
          title="Pinned sites"
          open={session.layout !== "build"}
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
                    <span class="sb-label">{site.title}</span>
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
          onChange={props.onLayout}
        />
      </div>
      <SiteDialog edit={edit()} onClose={() => setEdit(null)} />
    </nav>
  );
}
