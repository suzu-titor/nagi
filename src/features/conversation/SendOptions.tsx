import { Show } from "solid-js";
import type { AgentProvider } from "../../lib/contracts";
import { Icon, type MenuItem, openMenu } from "../../ui";
import {
  type Choice,
  type ChoicePatch,
  carryOn,
  choose,
  chosenEffort,
  chosenModel,
  chosenProvider,
  continuedRun,
  draft,
  effortsOf,
  fullName,
  helperLimits,
  helpersAtOnce,
  limitHelpers,
  mostHelpers,
  patchDraft,
  permission,
  providers,
  providersError,
  runs,
  undecidedRun,
  whyNot,
} from "./state";
import { isActive } from "./turn";
import { EFFORT } from "./words";

/** A message that is not the one in the open conversation. */
interface Elsewhere {
  from: Choice;
  choose: (patch: ChoicePatch) => void;
}

/** Every provider with its models, or with why it can't be used for this message. */
export const providerItems = (at: Elsewhere = { from: draft(), choose }): MenuItem[] =>
  (providers() ?? []).flatMap((p) => {
    const why = whyNot(p, at.from.mode);
    const current = chosenProvider(at.from)?.id === p.id;
    const item = (label: string, model: string | null) => ({
      label,
      checked: current && chosenModel(at.from) === model,
      onSelect: () => at.choose({ provider: p.id, model }),
    });
    return [
      { heading: p.name },
      ...(why
        ? [{ label: why, disabled: true, onSelect: () => {} }]
        : [item("Its own default model", null), ...p.models.map((m) => item(m.name, m.id))]),
    ];
  });

/** Who answers, and with which model. Without `at`, for the open conversation. */
export function ProviderPicker(props: { at?: Elsewhere }) {
  const at = (): Elsewhere => props.at ?? { from: draft(), choose };
  const using = () => chosenProvider(at().from);
  const effort = () => chosenEffort(at().from);
  const efforts = () => effortsOf(using(), chosenModel(at().from));
  return (
    <>
      <button
        type="button"
        class="cv-provider"
        aria-haspopup="menu"
        data-waiting={providers() ? undefined : ""}
        disabled={!providers()}
        onClick={(e) => openMenu(e.currentTarget, "Provider", providerItems(at()))}
      >
        <span>
          {using()
            ? fullName(using() as AgentProvider, chosenModel(at().from))
            : providers()
              ? "Provider"
              : providersError()
                ? "Unavailable"
                : "Finding assistants…"}
        </span>
        <Icon name="down" size={12} />
      </button>
      <Show when={efforts().length > 0}>
        <button
          type="button"
          class="cv-provider cv-effort"
          aria-haspopup="menu"
          aria-label={`Effort: ${EFFORT(effort())}`}
          title="How long it thinks before it answers"
          onClick={(e) =>
            openMenu(e.currentTarget, "Effort", [
              { heading: "Effort" },
              ...[null, ...efforts()].map((one) => ({
                label: EFFORT(one),
                checked: effort() === one,
                onSelect: () => at().choose({ effort: one }),
              })),
            ])
          }
        >
          <span>{effort() ? `${EFFORT(effort())} effort` : "Effort"}</span>
          <Icon name="down" size={12} />
        </button>
      </Show>
    </>
  );
}

const upTo = (n: number) =>
  n === 1 ? "one at a time" : Number.isFinite(n) ? `up to ${n} at once` : "as many as it needs";

/** What a build may do and where it starts from. */
export function BuildOptions() {
  const using = chosenProvider;
  /** Offered only by an agent that can do it. */
  const canHand = () => !!using() && !using()?.helpersReason;
  const chooseCount = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(
      e.currentTarget,
      "Helpers at once",
      helperLimits().map((n) => ({
        label:
          n === 1
            ? "One at a time"
            : Number.isFinite(n)
              ? `Up to ${n} at once`
              : "As many as it needs",
        checked: helpersAtOnce() === n,
        onSelect: () => limitHelpers(n),
      })),
    );
  const how = () => {
    const id = using()?.id ?? "claude";
    return permission() === "auto" && id !== "codex" ? ALONE : HOW[id];
  };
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
      <Show when={undecidedRun()} fallback={<span>{how()}</span>}>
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

const ALONE =
  "Works in a separate copy and asks for nothing. Its commands run with your own rights.";
const USUAL = "Works in a separate copy. Commands you allow still run with your own rights.";
/** What the person should know before a build starts, where providers differ. */
const HOW: Record<AgentProvider["id"], string> = {
  claude: USUAL,
  kimi: USUAL,
  codex:
    "Works in a separate copy. Codex runs commands in a sandbox of its own, without asking you first.",
  grok: "Works in a separate copy. Commands you allow still run with your own rights, and what you always allow in Grok itself runs without asking.",
  gemini:
    "Works in the project folder or a worktree. What you always allow in Antigravity itself runs without asking.",
};
