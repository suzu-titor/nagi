import { createMemo, For, Show } from "solid-js";
import type { AgentRun } from "../../lib/contracts";
import { firstLine } from "./words";

/** Most marks shown along the edge at once, so 300 turns still stay clean and clickable. */
const MAX_MARKS = 36;

interface Mark {
  runId: string;
  index: number;
  label: string;
  active: boolean;
}

/**
 * Quiet marks along the right edge of a Build conversation, one per turn (sampled evenly
 * on very long threads). Clicking jumps to that turn.
 */
export function TurnMarks(props: {
  runs: () => readonly AgentRun[];
  currentIndex: () => number;
  onJump: (runId: string, index: number) => void;
}) {
  const marks = createMemo<Mark[]>(() => {
    const all = props.runs();
    if (all.length < 2) return [];
    const cur = props.currentIndex();
    const step = all.length <= MAX_MARKS ? 1 : (all.length - 1) / (MAX_MARKS - 1);
    const count = Math.min(all.length, MAX_MARKS);
    const out: Mark[] = [];
    for (let i = 0; i < count; i += 1) {
      const idx = Math.min(all.length - 1, Math.round(i * step));
      const run = all[idx] as AgentRun;
      const nextIdx =
        i + 1 < count ? Math.min(all.length - 1, Math.round((i + 1) * step)) : all.length;
      out.push({
        runId: run.id,
        index: idx,
        label: `Turn ${idx + 1}: ${firstLine(run.text, 64)}`,
        active: cur >= idx && cur < nextIdx,
      });
    }
    return out;
  });

  return (
    <Show when={marks().length >= 2}>
      <nav class="wk-marks" aria-label="Turns in this conversation">
        <For each={marks()}>
          {(m) => (
            <button
              type="button"
              class="wk-mark"
              data-active={m.active ? "" : undefined}
              title={m.label}
              aria-label={m.label}
              aria-current={m.active ? "location" : undefined}
              onClick={() => props.onJump(m.runId, m.index)}
            >
              <span class="wk-mark-bar" />
            </button>
          )}
        </For>
      </nav>
    </Show>
  );
}
