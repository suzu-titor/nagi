import { createMemo, For, Show } from "solid-js";
import type { Notebook } from "../../../lib/contracts";
import { cards, cardsProject, hasTag } from "../cards";
import { nameOf } from "../pages";
import { day } from "./dates";
import { MiniCover } from "./MiniCover";
import { rowKeys } from "./Results";

/** The pages with a tag, in place of the books. The last changed is first. */
export function TagPages(props: {
  tag: string;
  workspaceId: string;
  books: Notebook[];
  onOpen: (notebookId: string, noteId: string) => void;
  /** Up from the first page goes back to the search field. */
  onLeave: () => void;
}) {
  let list!: HTMLUListElement;
  const shown = createMemo(() =>
    cards
      .filter((card) => !card.template && hasTag(card, props.tag))
      // Without a notebook that is known here, it is a sticky note.
      .map((card) => ({ card, book: props.books.find((b) => b.id === card.notebookId) }))
      .sort((a, b) => b.card.updatedAt - a.card.updatedAt),
  );
  const summary = () => {
    const n = shown().length;
    return `${n === 1 ? "1 page" : `${n || "No"} pages`} with #${props.tag}`;
  };

  return (
    <Show when={cardsProject() === props.workspaceId}>
      <p class="ui-hidden" role="status">
        {summary()}
      </p>
      <Show when={shown().length === 0}>
        <p class="lib-none">
          No page has #{props.tag}. Write it in the text of a page and the page appears here.
        </p>
      </Show>
      <ul
        ref={list}
        class="lib-found"
        aria-label={`Pages with #${props.tag}`}
        onKeyDown={(e) => rowKeys(e, list, props.onLeave)}
      >
        <For each={shown()}>
          {({ card, book }) => (
            <li>
              <button
                type="button"
                class="lib-hit"
                onClick={() => props.onOpen(card.notebookId, card.id)}
              >
                <strong>{nameOf(card)}</strong>
                <span class="lib-line">{card.tags.map((t) => `#${t}`).join(" ")}</span>
                <span class="lib-from">
                  <Show when={book}>{(b) => <MiniCover notebook={b()} width={16} />}</Show>
                  <span>
                    {book ? nameOf(book) : "Notes"}, {day(card.updatedAt)}
                  </span>
                </span>
              </button>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}
