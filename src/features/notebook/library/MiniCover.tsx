import type { Notebook } from "../../../lib/contracts";
import { SymbolArt } from "./Cover";

/** Thinner lines look right only on a bigger book. */
const stroke = (width: number) => (width < 20 ? 6.5 : width < 28 ? 5.5 : width < 40 ? 4.5 : 3.5);

/**
 * A small cover that says which notebook something is in. The title is always
 * beside it. 24 wide in a header, 28 by 40 in the list of notebooks.
 */
export function MiniCover(props: { notebook: Pick<Notebook, "color" | "symbol">; width?: number }) {
  const width = () => props.width ?? 24;
  const height = () => Math.round(width() * (width() >= 28 ? 10 / 7 : 35 / 24));
  return (
    <span
      class="nb-mini"
      aria-hidden="true"
      data-color={props.notebook.color}
      style={{
        width: `${width()}px`,
        height: `${height()}px`,
        // Room for the spine. A percentage here would be taken from whatever holds the cover.
        "padding-left": `${width() * 0.12}px`,
        "--stroke": stroke(width()),
      }}
    >
      <SymbolArt symbol={props.notebook.symbol} />
    </span>
  );
}
