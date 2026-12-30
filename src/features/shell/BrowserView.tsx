import { type Component, createMemo, Show } from "solid-js";
import { runtime, tabs } from "../../lib/app-state";
import { isUp } from "../browser/places";
import { NewTab } from "../newtab";
import type { ShellController } from "./controller";
import { NEW_TAB } from "./sites";

/** One tab: its page, or what a new tab shows. */
export function BrowserView(props: {
  id: string | null;
  shell: ShellController;
  pane: Component<{ tabId: string }>;
}) {
  const web = () => {
    const url = props.id && (runtime[props.id]?.url ?? tabs.find((t) => t.id === props.id)?.url);
    return !!url && url !== NEW_TAB;
  };
  /** A new tab page stays until the page that was opened from it can be seen. */
  const view = createMemo<{ id: string | null; web: boolean; stays: boolean }>((was) => {
    const [id, on] = [props.id, web()];
    const from = was?.id === id && (!was.web || was.stays);
    return { id, web: on, stays: on && !!id && from && !isUp(id) && !runtime[id]?.error };
  });
  return (
    <>
      <Show when={!view().web || view().stays}>
        <NewTab shell={props.shell} tabId={props.id} />
      </Show>
      <Show when={view().web}>
        <props.pane tabId={props.id as string} />
      </Show>
    </>
  );
}
