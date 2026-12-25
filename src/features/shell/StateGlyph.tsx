import { Show } from "solid-js";
import { needsYou, type ThreadState } from "./threads";

type Shape = "dot" | "arc" | "ring" | "check" | "cross" | "bar" | null;

function shapeOf(state: ThreadState, unread: boolean): Shape {
  if (needsYou(state)) return "dot";
  if (state === "working") return "arc";
  if (state === "failed" || state === "cut") return "cross";
  if (unread) return "ring";
  if (state === "queued" || state === "stopped") return "bar";
  return state === "done" ? "check" : null;
}

/** The sign at the left edge of a row. The row says the same in words. */
export function StateGlyph(props: { state: ThreadState; unread?: boolean }) {
  const shape = () => shapeOf(props.state, props.unread ?? false);
  return (
    <svg class="bw-glyph" data-shape={shape()} viewBox="0 0 16 16" aria-hidden="true">
      <Show when={shape() === "dot"}>
        <circle cx="8" cy="8" r="3.5" />
      </Show>
      <Show when={shape() === "arc"}>
        <path d="M13 8a5 5 0 1 1-5-5" />
      </Show>
      <Show when={shape() === "ring"}>
        <circle cx="8" cy="8" r="3.5" />
      </Show>
      <Show when={shape() === "check"}>
        <path d="m4.2 8.4 2.6 2.5 5-5.6" />
      </Show>
      <Show when={shape() === "cross"}>
        <path d="m4.8 4.8 6.4 6.4M11.2 4.8l-6.4 6.4" />
      </Show>
      <Show when={shape() === "bar"}>
        <path d="M5 8h6" />
      </Show>
    </svg>
  );
}
