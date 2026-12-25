import { For, Show } from "solid-js";
import type { Highlight, ResearchSource } from "../../lib/commands/research";
import { Icon, IconButton, openMenu } from "../../ui";
import { openSource } from "./place";
import { attempt, deleteHighlight, highlights, inOrder, sources } from "./state";
import { toNotebook } from "./to-notebook";

export const highlightsOf = (source: ResearchSource) =>
  inOrder(highlights.filter((h) => h.sourceId === source.id));

/** One highlight, as a strip of its colour beside the words. */
export function HighlightRow(props: { highlight: Highlight }) {
  const h = () => props.highlight;
  const menu = (at: MouseEvent | HTMLElement) =>
    openMenu(at, "This highlight", [
      {
        label: "Add to the notebook",
        icon: "notebook",
        onSelect: () => void toNotebook([{ ...h() }]),
      },
      {
        label: "Delete",
        icon: "trash",
        onSelect: () =>
          void attempt("The highlight could not be deleted.", () => deleteHighlight({ ...h() })),
      },
    ]);
  const open = () => {
    const { id, sourceId, place } = h();
    openSource(sourceId, place && { place: { ...place }, highlightId: id });
  };
  return (
    <li class="rs-highlight" data-color={h().color}>
      <button type="button" onClick={open} onContextMenu={(e) => menu(e)}>
        <q>{h().text}</q>
        <Show when={h().note}>
          <span>{h().note}</span>
        </Show>
        <Show when={!h().place}>
          <span class="rs-lost">No longer in the text</span>
        </Show>
      </button>
      <IconButton
        icon="more"
        size={14}
        label="More for this highlight"
        aria-haspopup="menu"
        onClick={(e) => menu(e.currentTarget)}
      />
    </li>
  );
}

/** All highlights of the open research, under the source they are in. */
export function HighlightList() {
  const groups = () => sources.filter((s) => highlights.some((h) => h.sourceId === s.id));
  return (
    <div class="rs-list">
      <div class="rs-rows">
        <For
          each={groups()}
          fallback={
            <p class="rs-hint">
              No highlights yet. Open a source, select some words and choose a colour.
            </p>
          }
        >
          {(source) => (
            <section class="rs-marked" aria-label={source.title}>
              <h3>{source.title}</h3>
              <ul>
                <For each={highlightsOf(source)}>{(h) => <HighlightRow highlight={h} />}</For>
              </ul>
            </section>
          )}
        </For>
      </div>
      <Show when={highlights.length > 1}>
        <button
          type="button"
          class="rs-all"
          onClick={() => void toNotebook(sources.flatMap(highlightsOf))}
        >
          <Icon name="notebook" size={14} />
          Add all {highlights.length} to the notebook
        </button>
      </Show>
    </div>
  );
}
