import { createMemo, Show } from "solid-js";
import type { Look } from "../../lib/prefs/look";
import type { Theme } from "../../lib/theme";
import { themeVars } from "./vars";

/** The tokens the little window is drawn with. */
const DRAWN = [
  "chrome",
  "sidebar",
  "current",
  "surface",
  "ink",
  "ink-3",
  "accent",
  "on-accent",
  "float-top",
  "float-bottom",
  "float-ink",
  "float-ink-2",
  "font-ui",
  "font-read",
  "corner-scale",
] as const;

/**
 * A window in miniature, painted in one theme's own colours: the chrome, a sheet of
 * paper on it, the accent on its one button and a graphite menu. `words` draws it
 * large, with real text so fonts show. Decoration only.
 */
export function WindowPreview(props: { theme: Theme; look: Look; words?: boolean }) {
  const paint = createMemo(() => {
    const vars = themeVars(props.theme, props.look);
    return Object.fromEntries(DRAWN.map((name) => [`--${name}`, vars[name] ?? ""]));
  });
  return (
    <span class="th-window" data-large={props.words ? "" : undefined} style={paint()} aria-hidden>
      <span class="th-bar">
        <i />
        <span class="th-address" />
        <i />
      </span>
      <span class="th-side">
        <i data-on />
        <i />
        <i />
      </span>
      <span class="th-sheet">
        <Show
          when={props.words}
          fallback={
            <>
              <b />
              <i />
              <i />
              <span class="th-button" />
            </>
          }
        >
          <span class="th-title">Field notes</span>
          <span class="th-text">The tide turns twice a day, and a little later each time.</span>
          <span class="th-button">Save page</span>
        </Show>
      </span>
      <span class="th-menu">
        <Show
          when={props.words}
          fallback={
            <>
              <i />
              <i />
            </>
          }
        >
          <span>Open</span>
          <span data-quiet>Ctrl+O</span>
        </Show>
      </span>
    </span>
  );
}
