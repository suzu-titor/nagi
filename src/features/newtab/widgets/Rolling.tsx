/**
 * Words and figures that change by themselves: what is new comes up from below, and what was
 * there goes out above it. Only the figure that changed moves. The old one is drawn by the style
 * sheet, so that the text says one time and never two.
 */
import { createEffect, Index, on } from "solid-js";
import { play, reducedMotion } from "../../../ui/motion";

function Part(props: { text: string }) {
  let outer!: HTMLSpanElement;
  let inner!: HTMLSpanElement;
  createEffect(
    on(
      () => props.text,
      (now, was) => {
        if (was === undefined || was === now) return;
        outer.dataset.was = was;
        play(
          inner,
          [
            { opacity: 0, translate: "0 0.5em" },
            { opacity: 0, offset: 0.08 },
            { opacity: 1, translate: "0 0" },
          ],
          "--t-clock",
        );
        // Without movement the new one only fades in, and nothing lies under it.
        const old = reducedMotion()
          ? undefined
          : play(
              outer,
              [
                { opacity: 1, translate: "0 0" },
                { opacity: 0, offset: 0.45 },
                { opacity: 0, translate: "0 -0.5em" },
              ],
              "--t-clock",
              { pseudoElement: "::before" },
            );
        if (!old) delete outer.dataset.was;
        else
          old.finished.then(
            () => delete outer.dataset.was,
            () => {},
          );
      },
    ),
  );
  return (
    <span class="nt-part" ref={outer}>
      <span ref={inner}>{props.text}</span>
    </span>
  );
}

/** `by` says what moves on its own: each figure of a time, each word of a date, or all of it. */
export function Rolling(props: { text: string; by?: "word" | "whole" }) {
  const parts = () => {
    if (props.by === "whole") return [props.text];
    return props.by === "word" ? props.text.split(/(?<= )/) : [...props.text];
  };
  return <Index each={parts()}>{(part) => <Part text={part()} />}</Index>;
}
