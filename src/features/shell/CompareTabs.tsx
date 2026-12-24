import { createSignal, createUniqueId, For, Show } from "solid-js";
import { runtime, tabs } from "../../lib/app-state";
import { Button, Dialog } from "../../ui";
import type { PageActions } from "./page-actions";
import { siteName } from "./sites";
import { tabTitle } from "./tab-title";
import "./page-actions.css";

const MOST = 3;

function Choose(props: { page: PageActions }) {
  const form = createUniqueId();
  const [chosen, setChosen] = createSignal<string[]>([]);
  const here = () => tabs.find((t) => t.id === props.page.tabId());
  const toggle = (id: string, on: boolean) =>
    setChosen((now) => (on ? [...now, id] : now.filter((x) => x !== id)));
  const full = () => chosen().length >= MOST;
  return (
    <Dialog
      open
      title="Compare tabs"
      onClose={props.page.closeChooser}
      footer={
        <>
          <Button kind="quiet" onClick={props.page.closeChooser}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" form={form} disabled={chosen().length === 0}>
            {chosen().length ? `Compare ${chosen().length + 1} tabs` : "Compare tabs"}
          </Button>
        </>
      }
    >
      <form
        id={form}
        class="pa-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (chosen().length) props.page.compare(chosen());
        }}
      >
        <p>
          Choose up to {MOST} tabs to compare with <q>{here() && tabTitle(here() as never)}</q>.
          Nagi reads them once, and nothing is sent until you press Send.
        </p>
        <fieldset class="pa-rows">
          <legend class="ui-hidden">Open tabs</legend>
          <For each={props.page.others()}>
            {(t, i) => (
              <label class="pa-row">
                <input
                  type="checkbox"
                  autofocus={i() === 0}
                  checked={chosen().includes(t.id)}
                  disabled={full() && !chosen().includes(t.id)}
                  onChange={(e) => toggle(t.id, e.currentTarget.checked)}
                />
                <span>{tabTitle(t)}</span>
                <small>
                  {siteName(runtime[t.id]?.url ?? t.url)}
                  <Show when={!runtime[t.id]?.live}>, not loaded</Show>
                </small>
              </label>
            )}
          </For>
        </fieldset>
      </form>
    </Dialog>
  );
}

/** Lets the person choose which open tabs are read together with this one. */
export function CompareTabs(props: { page: PageActions }) {
  return (
    <Show when={props.page.choosing()}>
      <Choose page={props.page} />
    </Show>
  );
}
