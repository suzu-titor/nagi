import { createMemo, For, Show } from "solid-js";
import type { Note, Notebook } from "../../../lib/contracts";
import { nameOf } from "../pages";
import { MiniCover } from "./MiniCover";
import { type Line, matchingLine, split } from "./match";
import type { Found } from "./search";

function Marked(props: { line: Line }) {
  return (
    <>
      {props.line.before}
      <Show when={props.line.match}>
        <mark>{props.line.match}</mark>
      </Show>
      {props.line.after}
    </>
  );
}

/** Arrow keys in a list of pages. Up from the first one leaves the list. */
export function rowKeys(event: KeyboardEvent, list: HTMLElement, onLeave: () => void): void {
  const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (!move) return;
  event.preventDefault();
  const rows = [...list.querySelectorAll("button")];
  const to = rows.indexOf(event.target as HTMLButtonElement) + move;
  if (to < 0) onLeave();
  else rows[to]?.focus();
}

/** The pages that hold the words, in place of the books. */
export function Results(props: {
  found: Found | null;
  failed: string | null;
  books: Notebook[];
  /** The tag the search is limited to. */
  tag: string | null;
  onOpen: (page: Note) => void;
  /** Up from the first result goes back to the search field. */
  onLeave: () => void;
}) {
  let list!: HTMLUListElement;
  const shown = createMemo(() =>
    (props.found?.pages ?? []).flatMap((page) => {
      const book = props.books.find((b) => b.id === page.notebookId);
      // Every notebook is known here but the one of the sticky notes.
      return [{ page, book }];
    }),
  );
  const summary = () => {
    if (!props.found) return "";
    const n = shown().length;
    return n === 1 ? "1 page found" : `${n || "No"} pages found`;
  };

  return (
    <>
      <p class="ui-hidden" role="status">
        {summary()}
      </p>
      <Show when={props.failed}>
        <p class="lib-none" role="alert">
          {props.failed}
        </p>
      </Show>
      <Show when={props.found && shown().length === 0}>
        <p class="lib-none">
          Nothing found for “{props.found?.query}”{props.tag ? ` in pages with #${props.tag}` : ""}.
          Search looks in page titles and text.
        </p>
      </Show>
      <ul
        ref={list}
        class="lib-found"
        aria-label="Pages found"
        onKeyDown={(e) => rowKeys(e, list, props.onLeave)}
      >
        <For each={shown()}>
          {({ page, book }) => (
            <li>
              <button type="button" class="lib-hit" onClick={() => props.onOpen(page)}>
                <strong>
                  <Marked line={split(nameOf(page), props.found?.query ?? "")} />
                </strong>
                <span class="lib-line">
                  <Marked line={matchingLine(page.body, props.found?.query ?? "")} />
                </span>
                <span class="lib-from">
                  <Show when={book} fallback={<span>Notes</span>}>
                    {(b) => (
                      <>
                        <MiniCover notebook={b()} width={16} />
                        <span>{nameOf(b())}</span>
                      </>
                    )}
                  </Show>
                </span>
              </button>
            </li>
          )}
        </For>
      </ul>
    </>
  );
}
