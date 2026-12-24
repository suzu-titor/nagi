import type { Notebook } from "../../../lib/contracts";
import { SYMBOLS } from "./symbols";
import "./library.css";

/** A small cover that says which notebook something is in. The title is always beside it. */
export function MiniCover(props: { notebook: Pick<Notebook, "color" | "symbol">; width?: number }) {
  return (
    <span
      class="nb-mini"
      aria-hidden="true"
      style={{
        "--cloth": `var(--cover-${props.notebook.color})`,
        "--cloth-mark": `var(--cover-${props.notebook.color}-mark, var(--cover-${props.notebook.color}-ink))`,
        width: `${props.width ?? 24}px`,
      }}
    >
      <svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <path d={SYMBOLS[props.notebook.symbol]} />
      </svg>
    </span>
  );
}
