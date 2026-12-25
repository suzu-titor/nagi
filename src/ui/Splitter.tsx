import { onCleanup } from "solid-js";

export interface SplitterProps {
  label: string;
  /** "vertical" is an upright bar between columns. */
  orientation: "vertical" | "horizontal";
  value: number;
  min: number;
  max: number;
  /** Set when dragging towards the start makes the panel larger. */
  invert?: boolean;
  /** Pixels per unit of value. 1 for pixel sizes, the container size for a fraction. */
  scale?: number;
  controls?: string;
  /** Which side of its neighbour it is placed on, for a layout that places it with CSS. */
  side?: string;
  onInput: (value: number) => void;
  /** Called once when a drag or key press settles. */
  onCommit: () => void;
  onReset: () => void;
}

const STEP = 16;
const BIG_STEP = 64;

/** Takes real layout space: a native page beside it would swallow an overlapping hit area. */
export function Splitter(props: SplitterProps) {
  let stop: (() => void) | undefined;
  const scale = () => props.scale || 1;
  const direction = () => (props.invert ? -1 : 1);
  const set = (value: number) => {
    const next = Math.min(props.max, Math.max(props.min, value));
    if (next !== props.value) props.onInput(next);
  };

  const drag = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const bar = event.currentTarget;
    const axis = props.orientation === "vertical" ? "clientX" : "clientY";
    const from = event[axis];
    const start = props.value;
    bar.focus({ preventScroll: true });
    bar.setPointerCapture?.(event.pointerId);
    bar.dataset.active = "";
    const move = (e: PointerEvent) => set(start + ((e[axis] - from) * direction()) / scale());
    stop = () => {
      bar.removeEventListener("pointermove", move);
      delete bar.dataset.active;
      stop = undefined;
      props.onCommit();
    };
    bar.addEventListener("pointermove", move);
  };

  const key = (event: KeyboardEvent) => {
    const [less, more] =
      props.orientation === "vertical" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    const step = ((event.shiftKey ? BIG_STEP : STEP) * direction()) / scale();
    if (event.altKey || event.ctrlKey) return;
    if (event.key === less) set(props.value - step);
    else if (event.key === more) set(props.value + step);
    else if (event.key === "Home") set(props.min);
    else if (event.key === "End") set(props.max);
    else if (event.key === "Enter") props.onReset();
    else return;
    event.preventDefault();
    props.onCommit();
  };

  onCleanup(() => stop?.());
  const now = (value: number) => Math.round(props.max <= 1 ? value * 100 : value);
  return (
    // biome-ignore lint/a11y/useSemanticElements: an hr cannot be a focusable, draggable separator
    <div
      class="ui-splitter"
      role="separator"
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      aria-label={props.label}
      aria-orientation={props.orientation}
      aria-controls={props.controls}
      data-side={props.side}
      aria-valuenow={now(props.value)}
      aria-valuemin={now(props.min)}
      aria-valuemax={now(props.max)}
      onPointerDown={drag}
      onPointerUp={() => stop?.()}
      onLostPointerCapture={() => stop?.()}
      onDblClick={() => {
        props.onReset();
        props.onCommit();
      }}
      onKeyDown={key}
    />
  );
}
