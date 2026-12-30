import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import type { AgentRun } from "../../lib/contracts";
import { Icon } from "../../ui";
import { clockTime, lasted } from "./rows";
import { isActive } from "./turn";

/**
 * The heading of a build turn's work: "Working for 12s" while it runs, then folds
 * into "Worked for 24s ›". Shows the end time at the right when open.
 */
export function TurnHead(props: {
  run: AgentRun;
  open: boolean;
  canFold: boolean;
  onToggle: () => void;
}) {
  const active = () => isActive(props.run.state);
  const [now, setNow] = createSignal(Date.now());

  createEffect(() => {
    if (!active()) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1_000);
    onCleanup(() => clearInterval(tick));
  });

  const start = () => props.run.startedAt ?? props.run.queuedAt;
  const elapsed = () => {
    const begin = start();
    if (!begin) return 0;
    const end = active() ? now() : (props.run.endedAt ?? begin);
    return Math.max(0, end - begin);
  };

  const label = () => {
    if (props.run.state === "queued") {
      const wait = elapsed();
      return wait >= 1_000 ? `Waiting for ${lasted(wait)}` : "Waiting for a free place";
    }
    if (active()) return `Working for ${lasted(elapsed())}`;
    const ms = elapsed();
    return ms > 0 ? `Worked for ${lasted(ms)}` : "Worked";
  };

  const endTime = () => {
    const at = props.run.endedAt;
    return !active() && props.open && at ? clockTime(at) : null;
  };

  return (
    <div
      class="wk-head"
      data-open={props.open ? "" : undefined}
      data-live={active() ? "" : undefined}
    >
      <button
        type="button"
        class="wk-head-btn"
        aria-expanded={props.canFold ? props.open : undefined}
        disabled={!props.canFold}
        onClick={() => props.canFold && props.onToggle()}
      >
        <span class="wk-head-label" data-glint={active() ? "" : undefined}>
          {label()}
        </span>
        <Show when={props.canFold && !active()}>
          <Icon name={props.open ? "down" : "right"} size={12} />
        </Show>
      </button>
      <Show when={endTime()}>{(t) => <time class="wk-head-time">{t()}</time>}</Show>
    </div>
  );
}
