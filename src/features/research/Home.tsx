import { Match, Show, Switch } from "solid-js";
import { workspace } from "../../lib/app-state";
import { BookDialogs } from "../notebook/library";
import { loadedProject, notebooks } from "../notebook/pages";
import { Desk } from "./Desk";
import { useGrowth } from "./grow";
import { shelf } from "./place";
import { QuestionBox } from "./QuestionBox";
import { openNotebook, Recent, usePreviews } from "./Recent";
import { Favorites, Sources } from "./Shelves";
import { all, listed } from "./state";

/** The home of Research: a question, the notebooks written in last, and the desk below. */
export function Home() {
  let root: HTMLDivElement | undefined;
  usePreviews();
  useGrowth(() => root);
  return (
    <Show when={listed() && loadedProject() === listed()}>
      <div ref={root} class="rs-scroll">
        <div
          class="rs-home"
          data-shelf={shelf() ?? undefined}
          data-empty={all.length + notebooks.length || shelf() ? undefined : ""}
        >
          <Switch>
            <Match when={shelf() === "sources"}>
              <Sources />
            </Match>
            <Match when={shelf() === "favorites"}>
              <Favorites />
            </Match>
            <Match when={true}>
              <div class="rs-begin">
                <h1>What do you want to find out?</h1>
                <QuestionBox />
              </div>
              <Recent />
              <Desk />
            </Match>
          </Switch>
        </div>
      </div>
      <BookDialogs workspaceId={workspace()?.id ?? ""} onMade={openNotebook} />
    </Show>
  );
}
