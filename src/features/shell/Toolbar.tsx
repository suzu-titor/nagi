import { Show } from "solid-js";
import type { RightPanel } from "../../lib/contracts";
import { IconButton } from "../../ui";
import { AddressField } from "./AddressField";
import type { ShellController } from "./controller";
import { NEW_TAB } from "./sites";

type Press = MouseEvent & { currentTarget: HTMLElement };

/** Browse and Research: moving through pages, the address, and what opens beside the page. */
export function Toolbar(props: {
  shell: ShellController;
  narrow: boolean;
  railOpen: boolean;
  splitOn: boolean;
  panel: RightPanel;
  onSplit: () => void;
  onNotebook: () => void;
  onAsk: () => void;
  onMore: (e: Press) => void;
}) {
  return (
    <header class="sh-toolbar" data-region="toolbar">
      <div class="sh-tools">
        <Show when={!props.narrow}>
          <IconButton
            icon="rail"
            label={props.railOpen ? "Hide sidebar" : "Show sidebar"}
            aria-expanded={props.railOpen}
            aria-controls="nagi-rail"
            onClick={() => props.shell.toggleRail()}
          />
        </Show>
        <IconButton
          icon="back"
          label="Back"
          keys="Alt+Left"
          disabled={!props.shell.live()?.canGoBack}
          onClick={() => props.shell.onTab("back")}
        />
        <IconButton
          icon="forward"
          label="Forward"
          keys="Alt+Right"
          disabled={!props.shell.live()?.canGoForward}
          onClick={() => props.shell.onTab("forward")}
        />
        <Show
          when={props.shell.live()?.loading}
          fallback={
            <IconButton
              icon="reload"
              label="Reload"
              keys="Ctrl+R"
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
        onSubmit={(text) => void props.shell.navigate(text)}
        onSelectTab={props.shell.selectTab}
        onToggleBookmark={() => void props.shell.toggleBookmark()}
      />
      <div class="sh-tools" data-end>
        <Show when={!props.narrow}>
          <IconButton
            icon="split"
            label={props.splitOn ? "Close split view" : "Split view"}
            keys="Ctrl+\"
            pressed={props.splitOn}
            onClick={() => props.onSplit()}
          />
          <IconButton
            icon="notebook"
            label="Notebook"
            pressed={props.panel === "notebook"}
            onClick={() => props.onNotebook()}
          />
          <IconButton
            icon="agent"
            label="Ask Nagi"
            keys="Ctrl+J"
            pressed={props.panel === "agent"}
            onClick={() => props.onAsk()}
          />
        </Show>
        <IconButton
          icon="more"
          label="More"
          aria-haspopup="menu"
          onClick={(e) => props.onMore(e)}
        />
      </div>
    </header>
  );
}
