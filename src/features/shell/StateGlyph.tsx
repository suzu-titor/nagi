import { Show } from "solid-js";
import { formatWorkingDuration, needsYou, type ThreadState } from "./threads";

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

export type StatusTone = "working" | "waiting" | "attention" | "danger" | "done" | "woke";

export interface TopStatus {
  label: string;
  tone: StatusTone;
  icon: "spin" | "dots" | "shield" | "help" | "review" | "alert" | "check" | "alarm";
  showDuration?: boolean;
}

/** Resolves the top-right status badge for a Build thread row, or null to show time. */
export function resolveTopStatus(input: {
  state: ThreadState;
  unread: boolean;
  woke: boolean;
}): TopStatus | null {
  switch (input.state) {
    case "queued":
      return { label: "Setting up", tone: "working", icon: "spin", showDuration: true };
    case "working":
      return { label: "Working", tone: "working", icon: "spin", showDuration: true };
    case "approval":
      return { label: "Approval", tone: "attention", icon: "shield" };
    case "question":
      return { label: "Input", tone: "attention", icon: "help" };
    case "review":
      return { label: "Review", tone: "attention", icon: "review" };
    case "failed":
      return { label: "Failed", tone: "danger", icon: "alert" };
    case "cut":
      return { label: "Cut off", tone: "danger", icon: "alert" };
    default:
      if (input.woke) return { label: "Woke", tone: "woke", icon: "alarm" };
      if (input.unread) return { label: "Done", tone: "done", icon: "check" };
      return null;
  }
}

/** Compact T3-style status indicator with icon and optional live running seconds. */
export function StatusBadge(props: { status: TopStatus; startedAt?: number | null; now: number }) {
  const duration = () =>
    props.status.showDuration ? formatWorkingDuration(props.startedAt, props.now) : "";
  return (
    <span class="rl-status" data-tone={props.status.tone}>
      <svg
        class="rl-status-icon"
        data-spin={props.status.icon === "spin" ? "" : undefined}
        viewBox="0 0 16 16"
        aria-hidden="true"
      >
        <Show when={props.status.icon === "spin"}>
          <circle
            cx="8"
            cy="8"
            r="5.5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-dasharray="4 3"
            stroke-linecap="round"
          />
        </Show>
        <Show when={props.status.icon === "dots"}>
          <circle
            cx="8"
            cy="8"
            r="5.5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-dasharray="2 3"
            stroke-linecap="round"
          />
          <circle cx="8" cy="8" r="1.5" fill="currentColor" />
        </Show>
        <Show when={props.status.icon === "shield"}>
          <path d="M8 2 3 3.8v4c0 3 2.1 5.2 5 6.2 2.9-1 5-3.2 5-6.2v-4L8 2Z" fill="currentColor" />
          <path
            d="M8 5.4v3M8 10.6h.01"
            stroke="var(--surface)"
            stroke-width="1.6"
            stroke-linecap="round"
          />
        </Show>
        <Show when={props.status.icon === "help"}>
          <circle cx="8" cy="8" r="6" fill="currentColor" />
          <path
            d="M6.4 6.2a1.7 1.7 0 0 1 3.2.7c0 1.1-1.6 1.3-1.6 2.3M8 11.4h.01"
            fill="none"
            stroke="var(--surface)"
            stroke-width="1.5"
            stroke-linecap="round"
          />
        </Show>
        <Show when={props.status.icon === "review"}>
          <circle cx="8" cy="8" r="6" fill="currentColor" />
          <path
            d="M8 5v3.5M6.2 8.5h3.6M6.2 11h3.6"
            fill="none"
            stroke="var(--surface)"
            stroke-width="1.4"
            stroke-linecap="round"
          />
        </Show>
        <Show when={props.status.icon === "alert"}>
          <circle cx="8" cy="8" r="6" fill="currentColor" />
          <path
            d="M8 5v3.4M8 10.9h.01"
            fill="none"
            stroke="var(--surface)"
            stroke-width="1.6"
            stroke-linecap="round"
          />
        </Show>
        <Show when={props.status.icon === "check"}>
          <circle cx="8" cy="8" r="6" fill="currentColor" />
          <path
            d="m5.3 8.2 1.9 1.9 3.6-4"
            fill="none"
            stroke="var(--surface)"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </Show>
        <Show when={props.status.icon === "alarm"}>
          <circle cx="8" cy="8.5" r="5.3" fill="currentColor" />
          <path
            d="M3.2 4.2 5 2.6M12.8 4.2 11 2.6"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linecap="round"
          />
          <path
            d="M8 5.8v2.8l1.8 1.1"
            fill="none"
            stroke="var(--surface)"
            stroke-width="1.4"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </Show>
      </svg>
      <span>{props.status.label}</span>
      <Show when={duration()}>{(text) => <span class="rl-status-time">{text()}</span>}</Show>
    </span>
  );
}
