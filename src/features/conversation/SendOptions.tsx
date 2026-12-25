import { Show } from "solid-js";
import type { AgentProvider } from "../../lib/contracts";
import { Icon, type MenuItem, openMenu } from "../../ui";
import {
  carryOn,
  choose,
  chosenEffort,
  chosenModel,
  chosenProvider,
  continuedRun,
  draft,
  effortsOf,
  fullName,
  helpersAtOnce,
  mostHelpers,
  patchDraft,
  providers,
  runs,
  undecidedRun,
  whyNot,
} from "./state";
import { isActive } from "./turn";
import { EFFORT } from "./words";

/** Every provider with its models, or with why it can't be used for this message. */
export const providerItems = (): MenuItem[] =>
  (providers() ?? []).flatMap((p) => {
    const why = whyNot(p, draft().mode);
    const current = chosenProvider()?.id === p.id;
    const item = (label: string, model: string | null) => ({
      label,
      checked: current && chosenModel() === model,
      onSelect: () => choose({ provider: p.id, model }),
    });
    return [
      { heading: p.name },
      ...(why
        ? [{ label: why, disabled: true, onSelect: () => {} }]
        : [item("Its own default model", null), ...p.models.map((m) => item(m.name, m.id))]),
    ];
  });

/** Who answers, and with which model. */
export function ProviderPicker() {
  const using = chosenProvider;
  const efforts = () => effortsOf(using(), chosenModel());
  return (
    <>
      <button
        type="button"
        class="cv-provider"
        aria-haspopup="menu"
        data-waiting={providers() ? undefined : ""}
        disabled={!providers()}
        onClick={(e) => openMenu(e.currentTarget, "Provider", providerItems())}
      >
        <span>
          {using()
            ? fullName(using() as AgentProvider, chosenModel())
            : providers()
              ? "Provider"
              : "Checking…"}
        </span>
        <Icon name="down" size={12} />
      </button>
      <Show when={efforts().length > 0}>
        <button
          type="button"
          class="cv-provider cv-effort"
          aria-haspopup="menu"
          aria-label={`Effort: ${EFFORT(chosenEffort())}`}
          title="How long it thinks before it answers"
          onClick={(e) =>
            openMenu(e.currentTarget, "Effort", [
              { heading: "Effort" },
              ...[null, ...efforts()].map((effort) => ({
                label: EFFORT(effort),
                checked: chosenEffort() === effort,
                onSelect: () => choose({ effort }),
              })),
            ])
          }
        >
          <span>{chosenEffort() ? `${EFFORT(chosenEffort())} effort` : "Effort"}</span>
          <Icon name="down" size={12} />
        </button>
      </Show>
    </>
  );
}

const upTo = (n: number) => (n === 1 ? "one at a time" : `up to ${n} at once`);

/** What a build may do and where it starts from. */
export function BuildOptions() {
  const using = chosenProvider;
  /** Offered only by an agent that can do it. */
  const canHand = () => !!using() && !using()?.helpersReason;
  const chooseCount = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(
      e.currentTarget,
      "Helpers at once",
      Array.from({ length: mostHelpers() }, (_, i) => i + 1).map((n) => ({
        label: n === 1 ? "One at a time" : `Up to ${n} at once`,
        checked: helpersAtOnce() === n,
        // The most there can be is the usual, so it follows the settings.
        onSelect: () => patchDraft({ helpersAtOnce: n === mostHelpers() ? null : n }),
      })),
    );
  return (
    <>
      <Show when={canHand()}>
        <span class="cv-hands">
          <label>
            <input
              type="checkbox"
              checked={draft().helpers}
              onChange={(e) => patchDraft({ helpers: e.currentTarget.checked })}
            />
            Can hand work to helpers
          </label>
          <Show when={draft().helpers && mostHelpers() > 1}>
            <button type="button" class="cv-link" aria-haspopup="menu" onClick={chooseCount}>
              {upTo(helpersAtOnce())}
            </button>
          </Show>
        </span>
      </Show>
      <Show when={runs().some((r) => r.mode === "ask" && !isActive(r.state))}>
        <label>
          <input
            type="checkbox"
            checked={draft().withReading}
            onChange={(e) => patchDraft({ withReading: e.currentTarget.checked })}
          />
          Also send earlier questions and pages
        </label>
      </Show>
      <Show when={undecidedRun()} fallback={<span>{HOW[using()?.id ?? "claude"]}</span>}>
        <span>
          {continuedRun()
            ? "Carries on from the changes that wait for your decision."
            : "Starts from the project, without the changes that wait for your decision."}{" "}
          <button type="button" class="cv-link" onClick={() => carryOn(!continuedRun())}>
            {continuedRun() ? "Start from the project instead" : "Carry on from them instead"}
          </button>
        </span>
      </Show>
    </>
  );
}

const USUAL = "Works in a separate copy. Commands you allow still run with your own rights.";
/** What the person should know before a build starts, where providers differ. */
const HOW: Record<AgentProvider["id"], string> = {
  claude: USUAL,
  kimi: USUAL,
  codex:
    "Works in a separate copy. Codex runs commands in a sandbox of its own, without asking you first.",
  grok: "Works in a separate copy. Commands you allow still run with your own rights, and what you always allow in Grok itself runs without asking.",
};
