import { Match, Switch } from "solid-js";
import { session } from "../../lib/app-state";
import { Compare } from "./Compare";
import { Home } from "./Home";
import { Overview } from "./Overview";
import { useResearch } from "./place";
import { Reader } from "./Reader";
import { current, loaded, sourceOf } from "./state";
import "./research.css";

/** What Research shows where the page would be. */
export function Research(props: { onBuild: () => void }) {
  useResearch();
  const ready = () => loaded() === session.research.id && current();
  const beside = () => session.research.beside.flatMap((id) => sourceOf(id) ?? []);
  return (
    <div class="rs">
      <Switch>
        <Match when={!session.research.id}>
          <Home />
        </Match>
        <Match
          when={
            ready() && session.research.view === "reader" && sourceOf(session.research.sourceId)
          }
        >
          {(source) => <Reader source={source()} />}
        </Match>
        <Match when={ready() && session.research.view === "compare" && beside().length > 1}>
          <Compare sources={beside()} />
        </Match>
        <Match when={ready()}>
          {(research) => <Overview research={research()} onBuild={props.onBuild} />}
        </Match>
      </Switch>
    </div>
  );
}
