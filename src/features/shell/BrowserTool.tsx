import { Show } from "solid-js";
import { runtime, session, tabs } from "../../lib/app-state";
import { Icon, IconButton, type MenuItem, openMenu } from "../../ui";
import { agentPage, watch, whose } from "../agentpage/state";
import { PickBar, PickButton } from "../annotate";
import { incognitoItem } from "../incognito/open";
import { NewTab } from "../newtab";
import { AddressField } from "./AddressField";
import type { ShellController } from "./controller";
import { keysOf } from "./shortcuts";
import { NEW_TAB } from "./sites";
import { tabTitle } from "./tab-title";
import type { ShellPanes } from "./types";

/** The page on screen in the Browser tool, or null on a new tab. */
export function shownPage(): string | null {
  const tab = tabs.find((t) => t.id === session.activeTabId);
  if (!tab) return null;
  return (runtime[tab.id]?.url ?? tab.url) === NEW_TAB ? null : tab.id;
}

/** The project's tabs inside Build, with the same address field as Browse. */
export function BrowserTool(props: { shell: ShellController; panes: ShellPanes }) {
  const listTabs = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const items: MenuItem[] = [
      ...(agentPage()
        ? [
            { label: `${whose()}'s page`, icon: "bot" as const, onSelect: () => watch(true) },
            "separator" as const,
          ]
        : []),
      ...props.shell.sorted().map((t) => ({
        label: tabTitle(t),
        checked: t.id === session.activeTabId,
        onSelect: () => props.shell.selectTab(t.id),
      })),
      "separator",
      {
        label: "New tab",
        icon: "plus",
        hint: keysOf("newTab"),
        onSelect: () => void props.shell.newTab(),
      },
      incognitoItem(),
      {
        label: "Close this tab",
        icon: "close",
        hint: keysOf("closeTab"),
        disabled: !session.activeTabId,
        onSelect: () => props.shell.closeTab(),
      },
    ];
    openMenu(e.currentTarget, "Tabs", items, "end");
  };
  const count = () => props.shell.sorted().length;

  return (
    <>
      <header class="bw-browser-bar">
        <IconButton
          icon="back"
          label="Back"
          keys={keysOf("back")}
          disabled={!props.shell.live()?.canGoBack}
          onClick={() => props.shell.onTab("back")}
        />
        <IconButton
          icon="forward"
          label="Forward"
          keys={keysOf("forward")}
          disabled={!props.shell.live()?.canGoForward}
          onClick={() => props.shell.onTab("forward")}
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
        <AddressField
          tab={props.shell.tab()}
          runtime={props.shell.live()}
          bookmarked={props.shell.bookmarked()}
          coming={props.shell.coming()}
          onSubmit={(text, aside) => void props.shell.navigate(text, undefined, aside)}
          onSelectTab={props.shell.selectTab}
          onToggleBookmark={() => void props.shell.toggleBookmark()}
        />
        <PickButton tabId={shownPage()} />
        <button type="button" class="bw-menu" aria-haspopup="menu" onClick={listTabs}>
          {count() === 1 ? "1 tab" : `${count()} tabs`}
          <Icon name="down" size={12} />
        </button>
      </header>
      <Show when={shownPage()} keyed>
        {(id) => <PickBar tabId={id} />}
      </Show>
      <div class="sh-half-body">
        <Show
          when={shownPage()}
          fallback={<NewTab shell={props.shell} tabId={session.activeTabId} />}
        >
          {(id) => <props.panes.browser tabId={id()} />}
        </Show>
      </div>
    </>
  );
}
