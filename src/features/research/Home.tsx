import { Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import { BookDialogs } from "../notebook/library";
import { loadedProject } from "../notebook/pages";
import { Bag } from "./Bag";
import { useGrowth } from "./grow";
import { openNotebook, usePreviews } from "./Recent";
import { listed, loadAll } from "./state";

/** The home of Research: the project's Bag of notebooks. */
export function Home() {
  let root: HTMLDivElement | undefined;
  usePreviews();
  useGrowth(() => root);
  return (
    <Show when={listed() && loadedProject() === listed()}>
      <div ref={root} class="rs-scroll">
        <Bag onReload={() => void loadAll().catch(() => {})} />
      </div>
      <BookDialogs
        workspaceId={workspace()?.id ?? ""}
        onMade={openNotebook}
        onTransferred={() => void loadAll().catch(() => {})}
      />
    </Show>
  );
}
