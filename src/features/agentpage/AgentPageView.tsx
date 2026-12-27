/** The assistant's page in the Browser tool: where it is, who has it, and the page itself. */
import { onCleanup, onMount, Show } from "solid-js";
import { Button, IconButton } from "../../ui";
import { BrowserPane } from "../browser/BrowserPane";
import {
  act,
  agentPage,
  pageName,
  setOnScreen,
  shortAddress,
  surface,
  watch,
  whose,
  working,
} from "./state";
import "./agentpage.css";

export function AgentPageView() {
  onMount(() => setOnScreen(true));
  onCleanup(() => setOnScreen(false));
  const held = () => working() && !!agentPage()?.held;
  const words = () => {
    if (!working()) return `${whose()} used this page`;
    if (held()) return `You have this page. ${whose()} waits`;
    return agentPage()?.doing ?? `${whose()} has this page`;
  };
  return (
    <>
      <header class="bw-browser-bar">
        <IconButton icon="back" label="Back" onClick={() => void act("back")} />
        <IconButton icon="reload" label="Reload" onClick={() => void act("reload")} />
        <span class="gp-address" title={agentPage()?.url}>
          {shortAddress(agentPage()?.url ?? "") || "Empty page"}
        </span>
        <button type="button" class="bw-menu" onClick={() => watch(false)}>
          Your tabs
        </button>
        <IconButton icon="close" label="Close this page" onClick={() => void act("close")} />
      </header>
      <div class="gp-driver" data-who={working() && !held() ? "assistant" : "person"}>
        <span
          class="gp-words"
          role="status"
          data-glint={working() && !held() && agentPage()?.doing ? "" : undefined}
        >
          {words()}
        </span>
        <Show when={working()}>
          <Show
            when={held()}
            fallback={
              <Button data-size="small" onClick={() => void act("take")}>
                Take control
              </Button>
            }
          >
            <Button data-size="small" kind="primary" onClick={() => void act("giveBack")}>
              Give back
            </Button>
          </Show>
        </Show>
      </div>
      <div class="sh-half-body">
        <Show when={agentPage()} keyed={false}>
          {(page) => <BrowserPane tabId={pageName(page())} surface={surface} />}
        </Show>
      </div>
    </>
  );
}
