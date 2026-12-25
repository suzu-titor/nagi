import { Show } from "solid-js";
import type { CoverColor, CoverSymbol, CoverTexture, Notebook } from "../../../lib/contracts";
import { pictureOf } from "./pictures";
import { SYMBOLS } from "./symbols";
import "./library.css";

/** 1 to 9 pages, then 10, 30 and 80 are the steps: a book gets thicker as it is written. */
export const thickness = (pages: number) =>
  pages >= 80 ? 5 : pages >= 30 ? 4 : pages >= 10 ? 3 : 2;

export function SymbolArt(props: { symbol: CoverSymbol; class?: string }) {
  return (
    <svg class={`symbol ${props.class ?? ""}`} viewBox="0 0 64 64" aria-hidden="true">
      <path d={SYMBOLS[props.symbol]} />
    </svg>
  );
}

/**
 * The whole book. It is only a picture: whatever holds it says the title and the
 * number of pages to a screen reader, and takes the hover and the focus.
 */
export function Cover(props: {
  title: string;
  color: CoverColor;
  symbol: CoverSymbol;
  texture?: CoverTexture;
  /** An address the page can show. It takes the place of the symbol. */
  picture?: string | null;
  pages?: number;
}) {
  return (
    <span
      class="book"
      data-color={props.color}
      data-texture={props.texture ?? "cloth"}
      data-thick={thickness(props.pages ?? 0)}
    >
      <span class="book-cover">
        <span class="book-title">{props.title}</span>
        <Show
          when={props.picture}
          fallback={<SymbolArt symbol={props.symbol} class="book-symbol" />}
        >
          {(picture) => <img class="book-picture" src={picture()} alt="" draggable={false} />}
        </Show>
        <span class="book-light" />
      </span>
    </span>
  );
}

/** The book of a notebook, with its own picture. */
export function NotebookCover(props: { book: Notebook }) {
  return (
    <Cover
      title={props.book.title.trim() || "Untitled"}
      color={props.book.color}
      symbol={props.book.symbol}
      texture={props.book.texture}
      picture={pictureOf(props.book)}
      pages={props.book.pages}
    />
  );
}
