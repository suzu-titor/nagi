import { Show } from "solid-js";
import { sidebarSide, type ToolbarItem } from "../../lib/prefs/frame";
import { tabsOnly } from "../../lib/windows";
import { Icon, IconButton } from "../../ui";
import { openTrail } from "../browser/trail";
import { ManagerButton } from "../passwords/ManagerButton";
import { PlayingButton } from "../player/PlayingButton";
import { DownloadsButton } from "../settings/downloads/DownloadsButton";
import { AddressField } from "./AddressField";
import { BackgroundButton } from "./BackgroundButton";
import type { ShellController } from "./controller";
import { NoteButton } from "./NoteButton";
import { keysOf } from "./shortcuts";
import { NEW_TAB } from "./sites";
import { arrangement } from "./view";

type Press = MouseEvent & { currentTarget: HTMLElement };

/** What the mode on screen has the bar say and do. */
export interface Bar {
  narrow: boolean;
  railOpen: boolean;
  splitOn: boolean;
  askOpen: boolean;
  notebookOpen: boolean;
  onSplit: () => void;
  onNotebook: () => void;
  onAsk: () => void;
  onMore: (e: Press) => void;
  /** Build has its conversation where the others have Ask, and one page beside it. */
  build?: { ready: boolean; beside: boolean; fits: boolean; page: boolean };
}

/** One for every mode: moving through pages, the address, and what opens beside the page. */
export function Toolbar(props: Bar & { shell: ShellController }) {
  const shown = (item: ToolbarItem) => arrangement().toolbar.includes(item);
  const mirrored = () => sidebarSide(arrangement()) === "right";
  /** Stands at the sidebar's own end of the bar. */
  const railButton = () => (
    <IconButton
      icon="rail"
      label={
        props.build ? "Show or hide sidebar" : props.railOpen ? "Hide sidebar" : "Show sidebar"
      }
      aria-expanded={props.build ? undefined : props.railOpen}
      aria-controls={props.build ? undefined : "nagi-rail"}
      data-rail-toggle=""
      disabled={props.build && !props.build.ready}
      onClick={() => props.shell.toggleRail()}
    />
  );
  const trail = (e: MouseEvent, way: "back" | "forward") => {
    const id = props.shell.tab()?.id;
    if (id) void openTrail(e, id, way);
  };
  return (
    <header class="sh-toolbar" data-region="toolbar">
      <div class="sh-tools">
        <Show when={!props.narrow && !mirrored() && !tabsOnly()}>{railButton()}</Show>
        <IconButton
          icon="back"
          label="Back"
          keys={keysOf("back")}
          disabled={!props.shell.live()?.canGoBack}
          onClick={() => props.shell.onTab("back")}
          onContextMenu={(e) => trail(e, "back")}
        />
        <IconButton
          icon="forward"
          label="Forward"
          keys={keysOf("forward")}
          disabled={!props.shell.live()?.canGoForward}
          onClick={() => props.shell.onTab("forward")}
          onContextMenu={(e) => trail(e, "forward")}
        />
        <Show
          when={props.shell.live()?.loading}
          fallback={
            <IconButton
              icon="reload"
              label="Reload"
              keys={keysOf("reload")}
              disabled={props.shell.url() === NEW_TAB}
              onClick={() => props.shell.onTab("reload")}
            />
          }
        >
          <IconButton icon="close" label="Stop loading" onClick={() => props.shell.onTab("stop")} />
        </Show>
      </div>
      <AddressField
        tab={props.shell.tab()}
        runtime={props.shell.live()}
        bookmarked={props.shell.bookmarked()}
        coming={props.shell.coming()}
        onSubmit={(text, aside) => void props.shell.navigate(text, undefined, aside)}
        onSelectTab={props.shell.selectTab}
        onToggleBookmark={() => void props.shell.toggleBookmark()}
      />
      <div class="sh-tools" data-end>
        {/* Build has fewer buttons here. Their room stays, so the address is where it always is. */}
        <Show when={props.build && !props.narrow}>
          <span
            class="sh-room"
            data-notebook={shown("notebook") ? "" : undefined}
            data-ask={shown("ask") && !props.build?.page ? "" : undefined}
            data-split={shown("split") && !props.build?.fits ? "" : undefined}
          />
        </Show>
        <Show when={props.build}>
          <PlayingButton actions={props.shell.actions} onSelectTab={props.shell.selectTab} />
        </Show>
        <Show when={!tabsOnly()}>
          <BackgroundButton actions={props.shell.actions} />
        </Show>
        <DownloadsButton />
        <Show when={!props.narrow && arrangement().manager}>
          <ManagerButton />
        </Show>
        <Show when={!props.narrow}>
          <NoteButton />
        </Show>
        <Show when={!props.narrow && (props.build ? props.build.fits : shown("split"))}>
          <IconButton
            icon="split"
            label={
              props.build
                ? `${props.build.beside ? "Hide the" : "Show a"} page beside Build`
                : props.splitOn
                  ? "Close split view"
                  : "Split view"
            }
            keys={keysOf("split")}
            pressed={props.build ? props.build.beside : props.splitOn}
            onClick={() => props.onSplit()}
          />
        </Show>
        <Show when={!props.narrow && !props.build && shown("notebook")}>
          <IconButton
            icon="notebook"
            label="Notebook"
            pressed={props.notebookOpen}
            onClick={() => props.onNotebook()}
          />
        </Show>
        <Show when={!props.narrow && (props.build ? props.build.page : shown("ask"))}>
          <button
            type="button"
            class="ui-icon-button sh-ask-btn"
            aria-label={props.build ? "Add this page to your message" : "Ask Nagi"}
            aria-pressed={props.build ? undefined : props.askOpen}
            title={
              props.build
                ? "Adds what you selected, or the whole page, to your message in Build"
                : `Ask Nagi (${keysOf("ask")})`
            }
            onClick={() => props.onAsk()}
          >
            <Icon name={props.build ? "plus" : "agent"} />
            <span class="sh-ask-label" aria-hidden="true">
              {props.build ? "Add" : "Ask"}
            </span>
          </button>
        </Show>
        <IconButton
          icon="more"
          label="More"
          aria-haspopup="menu"
          onClick={(e) => props.onMore(e)}
        />
        <Show when={!props.narrow && mirrored() && !tabsOnly()}>{railButton()}</Show>
      </div>
    </header>
  );
}
