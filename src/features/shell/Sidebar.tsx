import { type Component, createEffect, createSignal, type JSX, on, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { session } from "../../lib/app-state";
import type { Shortcut } from "../../lib/contracts";
import { Button, Icon, IconButton, play } from "../../ui";
import { newTabMenu } from "../incognito/open";
import { Player } from "../player";
import { ModeSwitch } from "../windows/ModeSwitch";
import { PinnedTiles } from "./PinnedTiles";
import { ProjectHead } from "./ProjectHead";
import { keysOf } from "./shortcuts";
import { TabList } from "./TabList";
import type { ShellActions } from "./types";
import { cameFrom, inYouTime, leaveYouTime } from "./you-time";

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
  onOpenProject: () => void;
  /** Research's own list, above the tabs or in their place. */
  research?: Component;
}) {
  const readingList = () =>
    !!props.research && session.research.id !== null && session.research.list !== "tabs";
  /** The home of Research has lists of its own, so the tabs are one line there. */
  const folded = () => !!props.research && session.research.id === null;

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

      <Show when={!readingList()}>
        <PinnedTiles onOpen={props.onOpenSite} />
      </Show>

      <Show when={props.research}>{(list) => <Dynamic component={list()} />}</Show>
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

      <Player actions={props.actions} onSelectTab={props.onSelectTab} />
      <div class="sb-foot">
        <Show
          when={!inYouTime()}
          fallback={
            <Button kind="quiet" icon="back" onClick={() => void leaveYouTime(props.actions)}>
              {cameFrom() ? `Back to ${cameFrom()?.name}` : "Leave You Time"}
            </Button>
          }
        >
          <ModeSwitch />
        </Show>
      </div>
    </nav>
  );
}
