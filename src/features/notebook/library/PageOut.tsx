import { For } from "solid-js";
import type { CoverColor, CoverSymbol, Notebook, NotebookPreview } from "../../../lib/contracts";
import { writing } from "../writing";
import { Cover, NotebookCover } from "./Cover";
import { linesOf } from "./previews";

/**
 * A notebook with a page drawn out from behind its cover. The page has its true first lines
 * on it, in the font it is written in. A picture like `Cover`: what holds it does the talking.
 */
export function PageOut(props: {
  book?: Notebook;
  /** The look of a notebook that is not there yet. */
  blank?: { color: CoverColor; symbol: CoverSymbol };
  preview?: NotebookPreview;
}) {
  return (
    <span class="out" aria-hidden="true">
      <span class="out-page" data-font={writing().font}>
        <span class="out-ink">
          <b>{props.preview?.title}</b>
          <For each={linesOf(props.preview?.text ?? "")}>
            {(line) => <span data-kind={line.kind}>{line.text}</span>}
          </For>
        </span>
      </span>
      <span class="out-book">
        {props.book ? (
          <NotebookCover book={props.book} />
        ) : (
          <Cover
            title=""
            color={props.blank?.color ?? "teal"}
            symbol={props.blank?.symbol ?? "leaf"}
          />
        )}
      </span>
    </span>
  );
}
