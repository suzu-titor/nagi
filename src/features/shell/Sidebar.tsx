import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  type JSX,
  on,
  Show,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { session, workspace } from "../../lib/app-state";
import type { Shortcut } from "../../lib/contracts";
import { Icon, IconButton, play, useSwapIn } from "../../ui";
import { newTabMenu } from "../incognito/open";
import { Player } from "../player";
import { isInternet, spaceHere } from "../spaces";
import { ModeSwitch } from "../windows/ModeSwitch";
import { ModeStrip } from "./ModeStrip";
import { PinnedTiles } from "./PinnedTiles";
import { ProjectHead } from "./ProjectHead";
import { Projects } from "./Projects";
import { keysOf } from "./shortcuts";
import { TabList } from "./TabList";
import type { ShellActions } from "./types";

function Section(props: {
  title: string;
  /** Closed until it is opened. What was chosen by hand counts until this changes. */
  folded?: boolean;
  grow?: boolean;
  action?: JSX.Element;
  children: JSX.Element;
}) {
  const [chosen, setChosen] = createSignal<boolean | null>(null);
  const open = () => chosen() ?? !props.folded;
  createEffect(
    on(
      () => props.folded,
      () => setChosen(null),
      { defer: true },
    ),
  );
  let body: HTMLDivElement | undefined;
  const toggle = () => {
    setChosen(!open());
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
  onTrust: () => void;
  /** Research's own list, above the tabs or in their place. */
  research?: Component;
}) {
  const readingList = () =>
    !!props.research && session.research.id !== null && session.research.list !== "tabs";
  /** The home of Research has lists of its own, so the tabs are one line there. */
  const folded = () => !!props.research && session.research.id === null;
  let root!: HTMLElement;
  /** Another mode has other projects and research, which come in under its name. */
  useSwapIn(
    () => root.querySelector(":scope > :is(.sb-places, .rs-side)"),
    createMemo(() => spaceHere()?.id),
    [
      { opacity: 0, translate: "0 4px" },
      { opacity: 1, translate: "0 0" },
    ],
  );

  return (
    <nav
      ref={root}
      id="nagi-rail"
      class="sb"
      aria-label="Project"
      data-region="rail"
      style={props.width === null ? undefined : { width: `${props.width}px` }}
    >
      <ModeStrip actions={props.actions} />
      <Show when={props.research && !props.tabsAbove && !isInternet(workspace())}>
        <ProjectHead actions={props.actions} onTrust={props.onTrust} />
      </Show>

      <Show when={!readingList()}>
        <PinnedTiles onOpen={props.onOpenSite} actions={props.actions} />
      </Show>

      <Show
        when={props.research}
        fallback={
          <Projects
            tabsAbove={props.tabsAbove}
            actions={props.actions}
            onSelectTab={props.onSelectTab}
            onNewTab={props.onNewTab}
            onTrust={props.onTrust}
          />
        }
      >
        {(list) => (
          <>
            <Dynamic component={list()} />
            <div class="sb-scroll" hidden={readingList()}>
              <Show when={!props.tabsAbove}>
                <Section
                  title="Tabs"
                  folded={folded()}
                  grow
                  action={
                    <IconButton
                      icon="plus"
                      label="New tab"
                      onContextMenu={(e) => newTabMenu(e, props.onNewTab)}
                      keys={keysOf("newTab")}
                      onClick={() => props.onNewTab()}
                    />
                  }
                >
                  <TabList onSelect={props.onSelectTab} actions={props.actions} />
                </Section>
              </Show>
            </div>
          </>
        )}
      </Show>

      <Player actions={props.actions} onSelectTab={props.onSelectTab} />
      <div class="sb-foot">
        <ModeSwitch />
      </div>
    </nav>
  );
}
