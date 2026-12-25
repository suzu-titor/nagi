/** What lies behind the widgets, and the ink that reads on it. */
import { Show } from "solid-js";
import type { Backdrop } from "../../lib/prefs/newtab";
import type { Theme } from "../../lib/theme";
import { type LiveSky, Sky, underWords } from "../sky";
import { brightened, css, type Paint, paint, samples } from "./backdrop";
import { usePicture } from "./picture";

export interface Painted extends Paint {
  /** What is drawn, before any shade. */
  background: string;
}

export function painted(backdrop: Backdrop, theme: Theme): Painted {
  const { kind, colors, angle, brightness } = backdrop;
  if (kind === "theme" || !colors.length) {
    const own = theme.backdrop.length ? theme.backdrop : [theme.colors.surface];
    return {
      background: "var(--backdrop)",
      ink: theme.colors.ink,
      shade: null,
      under: samples(own),
    };
  }
  const lit = colors.map((c) => brightened(c, brightness));
  if (kind === "picture") {
    // Kept as darkest, lightest and average. The average stands in until it loads.
    return { ...paint(lit), background: lit[2] ?? (lit[0] as string) };
  }
  const shown = kind === "color" ? lit.slice(0, 1) : lit;
  return { ...paint(samples(shown)), background: css(shown, angle) };
}

/** The living sky, with every word of the page on it. */
export function overSky(live: LiveSky): Painted {
  const paint = live.paint();
  return {
    background: "transparent",
    ink: paint.ink,
    shade: null,
    under: underWords(paint, live.scene().cover),
  };
}

export function BackdropLayer(props: { backdrop: Backdrop; painted: Painted; sky: LiveSky }) {
  const picture = usePicture(() =>
    props.backdrop.kind === "picture" ? props.backdrop.picture : null,
  );
  return (
    <div class="nt-backdrop" aria-hidden="true">
      <div class="nt-wall" style={{ background: props.painted.background }} />
      <Show when={props.backdrop.kind === "sky"}>
        <Sky live={props.sky} hushed />
      </Show>
      <Show when={picture()}>
        {(url) => (
          <div
            class="nt-picture"
            style={{
              "background-image": `url("${url()}")`,
              // Past the edges, so a blur has no pale rim.
              inset: `-${props.backdrop.blur * 2}px`,
              filter: `blur(${props.backdrop.blur}px) brightness(${props.backdrop.brightness})`,
            }}
          />
        )}
      </Show>
      <Show when={props.painted.shade}>
        {(shade) => (
          <div class="nt-shade" style={{ background: shade().color, opacity: shade().alpha }} />
        )}
      </Show>
    </div>
  );
}
