import { createSignal, For, onMount, Show } from "solid-js";
import type { UsageLimits, UsageWindow } from "../../lib/commands/usage";
import { AppError, call } from "../../lib/ipc";
import { Button } from "../../ui";
import { ProviderMark } from "../conversation/ProviderMark";
import { loadProviders, providers } from "../conversation/state";
import { Group } from "../settings/parts";
import { dayAndTime } from "../tasks/when";

const NEARLY = 90;

function windowName(w: UsageWindow): string {
  const hours = w.minutes && w.minutes < 24 * 60 ? Math.round(w.minutes / 60) : 0;
  const name = {
    session: hours ? `${hours} hours` : "Session",
    week: "Week",
    month: "Month",
    other: "Limit",
  }[w.kind];
  return w.models ? `${name}, ${w.models}` : name;
}
/** Never rounded up to full, nor down to nothing. */
const percent = (used: number) =>
  used > 0 && used < 1 ? "under 1%" : `${used < 100 ? Math.min(99, Math.round(used)) : 100}%`;

function Meter(props: { of: UsageWindow }) {
  const used = () => Math.min(100, Math.max(0, props.of.used));
  return (
    <li
      class="use-limit"
      data-state={used() >= 100 ? "full" : used() >= NEARLY ? "near" : undefined}
    >
      <span>{windowName(props.of)}</span>
      {/* biome-ignore lint/a11y/useSemanticElements: the parts of a <meter> can't be styled alike in both themes */}
      <div
        class="use-meter"
        role="meter"
        aria-label={windowName(props.of)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(used())}
        aria-valuetext={`${percent(used())} used`}
      >
        <i style={{ width: `${used()}%` }} />
      </div>
      <strong>{used() >= 100 ? "Used up" : `${percent(used())} used`}</strong>
      <small>
        {props.of.resetsAt ? `Starts anew ${dayAndTime(props.of.resetsAt)}` : "No time given"}
      </small>
    </li>
  );
}

/** How much of each subscription is used, in the provider's own numbers. */
export function PlanLimits() {
  const [limits, setLimits] = createSignal<UsageLimits[] | null>(null);
  const [asking, setAsking] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  const load = async (again: boolean) => {
    setAsking(true);
    setProblem(null);
    try {
      setLimits(await call("usage_limits", { again }));
    } catch (e) {
      setProblem(e instanceof AppError ? e.message : "Couldn't ask the assistants. Try again.");
    } finally {
      setAsking(false);
    }
  };
  onMount(() => {
    void load(false);
    if (!providers()) void loadProviders().catch(() => {});
  });
  const nameOf = (id: string) => providers()?.find((p) => p.id === id)?.name ?? id;
  const oldest = () => Math.min(...(limits() ?? []).map((l) => l.readAt));

  return (
    <Group title="Your plans">
      <div data-setting="limits plan subscription session week reset quota usage left">
        <div class="use-asked">
          <p class="st-note">
            {problem() ??
              (limits()?.length
                ? `As each assistant reported it ${dayAndTime(oldest())}. Other programs count too.`
                : asking()
                  ? "Asking your assistants…"
                  : "No assistant is installed on this computer.")}
          </p>
          <Button disabled={asking()} onClick={() => void load(true)}>
            {asking() ? "Checking…" : "Check again"}
          </Button>
        </div>
        <For each={limits()}>
          {(one) => (
            <section class="use-plan" aria-label={nameOf(one.provider)}>
              <h4>
                <ProviderMark id={one.provider} />
                {nameOf(one.provider)}
                <Show when={one.plan}>{(plan) => <small>{plan()}</small>}</Show>
              </h4>
              <Show when={one.windows.length > 0} fallback={<p class="st-note">{one.reason}</p>}>
                <ul>
                  <For each={one.windows}>{(w) => <Meter of={w} />}</For>
                </ul>
              </Show>
            </section>
          )}
        </For>
      </div>
    </Group>
  );
}
