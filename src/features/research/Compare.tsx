import { For, Show } from "solid-js";
import type { ResearchSource } from "../../lib/commands/research";
import { Button, IconButton } from "../../ui";
import { compareWithAi } from "./ask";
import { KeptText } from "./KeptText";
import { openCompare, openSource, openStart } from "./place";
import { NoText, originOf } from "./Reader";

function Column(props: { source: ResearchSource; onClose: () => void }) {
  let scroller!: HTMLDivElement;
  return (
    <section class="rs-column" aria-label={props.source.title}>
      <header>
        <button type="button" title="Read on its own" onClick={() => openSource(props.source.id)}>
          <strong>{props.source.title}</strong>
          <span>{originOf(props.source)}</span>
        </button>
        <IconButton
          icon="close"
          size={13}
          label={`Take out ${props.source.title}`}
          onClick={props.onClose}
        />
      </header>
      <div class="rs-scroll" ref={scroller}>
        <Show when={props.source.characters > 0} fallback={<NoText source={props.source} />}>
          <KeptText source={props.source} scroller={() => scroller} />
        </Show>
      </div>
    </section>
  );
}

/** Two or three sources side by side. The comparison by AI is only on request. */
export function Compare(props: { sources: ResearchSource[] }) {
  const without = (id: string) => {
    const left = props.sources.filter((s) => s.id !== id).map((s) => s.id);
    const [only] = left;
    if (left.length > 1) openCompare(left);
    else if (only) openSource(only);
    else openStart();
  };
  return (
    <section class="rs-reader" aria-label="Side by side">
      <header class="rs-head">
        <Button kind="quiet" icon="back" onClick={openStart}>
          Overview
        </Button>
        <span class="rs-gap" />
        <Button icon="agent" onClick={() => void compareWithAi(props.sources)}>
          Compare with AI
        </Button>
      </header>
      <div class="rs-columns">
        <For each={props.sources}>
          {(source) => <Column source={source} onClose={() => without(source.id)} />}
        </For>
      </div>
    </section>
  );
}
