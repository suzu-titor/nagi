/**
 * The window in miniature, arranged as chosen: the desk, the bar, the sidebar with its tabs, the
 * application rail and the sheets, in the colours of the theme in use. Decoration only.
 */
import { createMemo, For, Show } from "solid-js";
import { type Frame, type Side, sidebarSide } from "../../lib/prefs/frame";
import { look, shownTheme } from "../themes/appearance";
import { themeVars } from "../themes/vars";

/** The dialog has its own surfaces, so the drawing takes the window's colours by name. */
const DRAWN = ["chrome", "surface", "current", "ink", "ink-3", "corner-scale"] as const;

export function LayoutPreview(props: { frame: Frame }) {
  const paint = createMemo(() => {
    const vars = themeVars(shownTheme(), look());
    return Object.fromEntries(DRAWN.map((name) => [`--${name}`, vars[name] ?? ""]));
  });
  const side = () => sidebarSide(props.frame);
  /** What lies on one side of the page. One sheet holds whichever of two is open. */
  const panel = (at: Side) =>
    [props.frame.ask === at && "Ask", props.frame.notebook === at && "Notebook"]
      .filter(Boolean)
      .join(" or ");
  const Panel = (p: { at: Side }) => (
    <Show when={panel(p.at)}>
      {(name) => (
        <span class="lp-sheet lp-panel">
          <b>{name()}</b>
          <i />
          <i />
          <i />
        </span>
      )}
    </Show>
  );
  const Rail = () => (
    <span class="lp-rail">
      <i />
      <i />
      <i />
    </span>
  );
  const Sidebar = () => (
    <Show when={!props.frame.compact} fallback={<span class="lp-away" />}>
      <span class="lp-side">
        <Show when={props.frame.tabs !== "top"}>
          <For each={[0, 1, 2]}>{(i) => <i data-on={i === 0 ? "" : undefined} />}</For>
        </Show>
        <span class="lp-foot" />
      </span>
    </Show>
  );
  return (
    <span
      class="lp"
      data-compact-tabs={props.frame.compactTabs ? "" : undefined}
      style={paint()}
      aria-hidden
    >
      <span class="lp-bar">
        <span class="lp-address" />
        <span class="lp-caption">
          <i />
          <i />
          <i />
        </span>
      </span>
      <Show when={props.frame.tabs === "top"}>
        <span class="lp-strip">
          <For each={[0, 1, 2, 3]}>{(i) => <i data-on={i === 0 ? "" : undefined} />}</For>
        </span>
      </Show>
      <span class="lp-body">
        <Show when={props.frame.apps === "left"}>
          <Rail />
        </Show>
        <Show when={side() === "left"}>
          <Sidebar />
        </Show>
        <Panel at="left" />
        <span class="lp-sheet lp-page">
          <b />
          <i />
          <i />
          <i />
        </span>
        <Panel at="right" />
        <Show when={side() === "right"}>
          <Sidebar />
        </Show>
        <Show when={props.frame.apps === "right"}>
          <Rail />
        </Show>
      </span>
    </span>
  );
}
