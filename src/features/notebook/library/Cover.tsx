import type { CoverColor, CoverSymbol } from "../../../lib/contracts";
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
  pages?: number;
}) {
  return (
    <span class="book" data-color={props.color} data-thick={thickness(props.pages ?? 0)}>
      <span class="book-cover">
        <span class="book-title">{props.title}</span>
        <SymbolArt symbol={props.symbol} class="book-symbol" />
      </span>
    </span>
  );
}
