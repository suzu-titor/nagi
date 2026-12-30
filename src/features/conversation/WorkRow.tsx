import { createSignal, For, Show } from "solid-js";
import type { BuildCompacted, BuildStep } from "../../lib/commands/build";
import type { AgentItem } from "../../lib/contracts";
import { Icon, type IconName } from "../../ui";
import { groupLine, isStep, lasted, type Step, stepLine, whatOf } from "./rows";

const ICONS: Record<BuildStep["what"], IconName> = {
  thinking: "thought",
  read: "eye",
  edit: "edit",
  command: "terminal",
  search: "search",
  web: "globe",
  agent: "bot",
  tool: "tool",
};

const formatK = (n: number): string =>
  n >= 1_000 ? `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n);

/** One quiet line for a step, opening in place to show command, live output, exit code or diff. */
export function StepRow(props: {
  step: Step;
  runId: string;
  live?: boolean;
  children?: Step[];
  onOpenFile?: (path: string, line: number | null) => void;
  onOpenDiff?: (runId: string) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const what = () => whatOf(props.step);
  const running = () =>
    props.step.kind === "step" ? props.step.state === "running" : Boolean(props.live);
  const failed = () => props.step.kind === "step" && props.step.state === "failed";
  const line = () => stepLine(props.step, running());
  const full = () => (props.step.kind === "step" ? props.step : null);

  const hasBody = () => {
    const s = full();
    if (!s) return props.step.detail.includes("\n") || props.step.detail.length > 90;
    return (
      Boolean(s.output) ||
      s.exitCode !== null ||
      s.files.length > 0 ||
      (props.children?.length ?? 0) > 0 ||
      s.detail.length > 70 ||
      s.detail.includes("\n") ||
      what() === "command" ||
      what() === "edit"
    );
  };

  const duration = () => {
    const s = full();
    if (!s?.endedAt || !s.startedAt) return null;
    const ms = s.endedAt - s.startedAt;
    return ms >= 1_000 ? lasted(ms) : null;
  };

  return (
    <div
      class="wk-step"
      data-what={what()}
      data-live={running() ? "" : undefined}
      data-failed={failed() ? "" : undefined}
      data-open={open() ? "" : undefined}
    >
      <button
        type="button"
        class="wk-row"
        aria-expanded={hasBody() ? open() : undefined}
        disabled={!hasBody()}
        onClick={() => hasBody() && setOpen((v) => !v)}
      >
        <Icon name={ICONS[what()]} size={15} />
        <span class="wk-row-text" data-glint={running() ? "" : undefined}>
          <Show when={line().verb}>
            <span class="wk-row-verb">{line().verb}</span>
            <Show when={line().detail}> </Show>
          </Show>
          <Show when={line().detail}>
            <span class={what() === "thinking" ? "wk-row-thought" : "wk-row-detail"}>
              {line().detail}
            </span>
          </Show>
        </span>
        <Show when={full()?.exitCode !== null && full()?.exitCode !== undefined}>
          <span
            class="wk-exit"
            data-bad={full()?.exitCode !== 0 ? "" : undefined}
            title={`Exit code ${full()?.exitCode}`}
          >
            exit {full()?.exitCode}
          </span>
        </Show>
        <Show when={duration()}>{(d) => <span class="wk-dur">{d()}</span>}</Show>
        <Show when={hasBody()}>
          <Icon name={open() ? "down" : "right"} size={12} />
        </Show>
      </button>

      <Show when={open() && hasBody()}>
        <div class="wk-step-body">
          <Show when={what() === "thinking"}>
            <p class="wk-thought-full">{full()?.output || props.step.detail}</p>
          </Show>
          <Show when={what() !== "thinking" && props.step.detail}>
            <div class="wk-step-cmd">
              <code>{props.step.detail}</code>
              <Show when={what() === "edit" && props.onOpenDiff}>
                <button
                  type="button"
                  class="wk-step-diff"
                  onClick={() => props.onOpenDiff?.(props.runId)}
                >
                  Open diff
                </button>
              </Show>
            </div>
          </Show>
          <Show when={full()?.files.length}>
            <ul class="wk-step-files">
              <For each={full()?.files}>
                {(f) => (
                  <li>
                    <button
                      type="button"
                      class="wk-file-btn"
                      onClick={() => props.onOpenFile?.(f.path, null)}
                    >
                      {f.path}
                    </button>
                    <span class="wk-file-counts">
                      <Show when={f.added > 0}>
                        <span class="wk-added">+{f.added}</span>
                      </Show>
                      <Show when={f.removed > 0}>
                        <span class="wk-removed">-{f.removed}</span>
                      </Show>
                    </span>
                  </li>
                )}
              </For>
            </ul>
            <Show when={what() !== "edit" && props.onOpenDiff}>
              <button
                type="button"
                class="wk-step-diff"
                onClick={() => props.onOpenDiff?.(props.runId)}
              >
                Open diff
              </button>
            </Show>
          </Show>
          <Show when={what() !== "thinking" && full()?.output}>
            {(out) => (
              <pre class="wk-step-out" data-live={running() ? "" : undefined}>
                {out()}
              </pre>
            )}
          </Show>
          <Show when={full()?.cut}>
            <p class="wk-step-note">Output was trimmed to keep the conversation responsive.</p>
          </Show>
          <Show when={(props.children?.length ?? 0) > 0}>
            <div class="wk-substeps">
              <For each={props.children}>
                {(child) => (
                  <StepRow
                    step={child}
                    runId={props.runId}
                    onOpenFile={props.onOpenFile}
                    onOpenDiff={props.onOpenDiff}
                  />
                )}
              </For>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}

/** Several consecutive steps collapsed into one line ("Changed 1 file and ran 2 commands"). */
export function GroupRow(props: {
  indices: number[];
  items: AgentItem[];
  runId: string;
  onOpenFile?: (path: string, line: number | null) => void;
  onOpenDiff?: (runId: string) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const steps = () => props.indices.map((i) => props.items[i]).filter(isStep);
  const hasEdit = () => steps().some((s) => whatOf(s) === "edit");

  return (
    <div class="wk-group" data-open={open() ? "" : undefined}>
      <div class="wk-group-line">
        <button
          type="button"
          class="wk-row"
          aria-expanded={open()}
          onClick={() => setOpen((v) => !v)}
        >
          <Icon name="hammer" size={15} />
          <span class="wk-row-text">{groupLine(steps())}</span>
          <Icon name={open() ? "down" : "right"} size={12} />
        </button>
        <Show when={hasEdit() && props.onOpenDiff}>
          <button
            type="button"
            class="wk-step-diff"
            onClick={() => props.onOpenDiff?.(props.runId)}
          >
            Open diff
          </button>
        </Show>
      </div>
      <Show when={open()}>
        <div class="wk-group-items">
          <For each={steps()}>
            {(step) => (
              <StepRow
                step={step}
                runId={props.runId}
                onOpenFile={props.onOpenFile}
                onOpenDiff={props.onOpenDiff}
              />
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

/** Shown when the provider shortened its context window. */
export function CompactedRow(props: { item: BuildCompacted }) {
  const detail = () => {
    const { before, after } = props.item;
    if (before !== null && after !== null) return `${formatK(before)} to ${formatK(after)} tokens`;
    if (after !== null) return `${formatK(after)} tokens`;
    return null;
  };
  return (
    <div class="wk-compacted" role="note">
      <Icon name="shorter" size={14} />
      <span>Compacted conversation</span>
      <Show when={detail()}>{(d) => <span class="wk-dur">{d()}</span>}</Show>
    </div>
  );
}
