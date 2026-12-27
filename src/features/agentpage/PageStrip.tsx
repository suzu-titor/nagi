/** Says over the message box that the assistant uses a page, and brings it into view. */
import { createEffect, on, Show } from "solid-js";
import { Button, Icon } from "../../ui";
import { threadId } from "../conversation/state";
import { openToolTab } from "../shell/tools";
import { setNarrowPane } from "../shell/view";
import {
  act,
  agentPage,
  listen,
  lookUp,
  onScreen,
  shortAddress,
  watch,
  whose,
  working,
} from "./state";
import "./agentpage.css";

export function PageStrip() {
  listen();
  createEffect(on(threadId, (id) => id && void lookUp(id)));
  const held = () => !!agentPage()?.held;
  return (
    <Show when={working() && !onScreen() && agentPage()}>
      {(page) => (
        <div class="gp-strip" role="status">
          <Icon name="browse" size={14} />
          <span class="gp-words">
            {held() ? `You have the page. ${whose()} waits` : `${whose()} uses a page`}
            <Show when={page().url}>
              <span class="gp-where"> {shortAddress(page().url)}</span>
            </Show>
          </span>
          <Show when={held()}>
            <Button data-size="small" kind="primary" onClick={() => void act("giveBack")}>
              Give back
            </Button>
          </Show>
          <Button
            data-size="small"
            onClick={() => {
              watch(true);
              openToolTab("browser");
              setNarrowPane("tool");
            }}
          >
            {held() ? "Show" : "Watch"}
          </Button>
        </div>
      )}
    </Show>
  );
}
