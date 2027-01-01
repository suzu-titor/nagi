import { Show } from "solid-js";
import { session, settings } from "../../lib/app-state";
import type { AgentProvider } from "../../lib/contracts";
import { Icon, type MenuItem, openMenu } from "../../ui";
import { calledIn, itsDefault } from "../providers/names";
import { newBuild } from "../t3";
import { ProviderMark } from "./ProviderMark";
import {
  automatic,
  type Choice,
  type ChoicePatch,
  carryOn,
  choose,
  chosenEffort,
  chosenModel,
  chosenProvider,
  continuedRun,
  conversation,
  draft,
  effortsOf,
  fullName,
  helperLimits,
  helpersAtOnce,
  limitHelpers,
  modelName,
  mostHelpers,
  patchDraft,
  permission,
  pickedModel,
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

/** More models than these get a menu of their own, so that every provider stays in sight. */
const MOST_MODELS = 4;

/** Where Nagi picks the model itself: for a question in Browse. */
const chooses = (from: Choice) => from.mode === "ask" && conversation.mode === "browse";

/** Every provider with its models, or with why it can't be used for this message. */
export const providerItems = (at: Elsewhere = { from: draft(), choose }): MenuItem[] => [
  ...(chooses(at.from)
    ? [
        {
          label: "Automatic",
          checked: !!automatic(at.from),
          hint: "Fast, smarter when needed",
          onSelect: () => at.choose({ model: null, effort: null }),
        },
      ]
    : []),
  ...(providers() ?? []).flatMap((p): MenuItem[] => {
    const why = whyNot(p, at.from.mode);
    const current = chosenProvider(at.from)?.id === p.id;
    const item = (label: string, model: string | null) => ({
      label,
      checked: current && !automatic(at.from) && pickedModel(at.from) === model,
      onSelect: () => at.choose({ provider: p.id, model }),
    });
    const called = calledIn(p, at.from.mode);
    if (why) return [{ heading: called }, { label: why, disabled: true, onSelect: () => {} }];
    const models = p.models.map((m) => item(m.name, m.id));
    const picked = models.find((m) => m.checked)?.label;
    return [
      { heading: called },
      // In Browse, Automatic stands for all of these, unless there is nothing else to choose.
      ...(chooses(at.from) && models.length ? [] : [item(itsDefault(p), null)]),
      ...(models.length > MOST_MODELS
        ? [{ label: "Another model", checked: !!picked, hint: picked, items: models }]
        : models),
    ];
  }),
];

/** A build from Browse or Research starts a conversation of its own in the new Build. */
const buildsThere = (mode: Choice["mode"]) =>
  mode === "build" && newBuild() && session.layout !== "build";

/** How hard it thinks, as one row under the models. */
const effortItems = (
  efforts: string[],
  now: string | null,
  auto: boolean,
  take: (one: string | null) => void,
) =>
  efforts.length === 0
    ? []
    : ([
        "separator",
        {
          label: "Effort",
          hint: now === null && auto ? "Automatic" : EFFORT(now),
          items: [null, ...efforts].map((one) => ({
            label: one === null && auto ? "Automatic" : EFFORT(one),
            checked: now === one,
            onSelect: () => take(one),
          })),
        },
      ] satisfies MenuItem[]);

/** Who answers, with which model and how hard it thinks. Without `at`, for the open conversation. */
export function ProviderPicker(props: { at?: Elsewhere }) {
  const at = (): Elsewhere => props.at ?? { from: draft(), choose };
  const using = () => chosenProvider(at().from);
  const effort = () => chosenEffort(at().from);
  const auto = () => automatic(at().from) !== null;
  /** What was chosen, and not what Nagi picks with the model. */
  const ownEffort = () =>
    auto() ? (at().from.provider && at().from.effort ? effort() : null) : effort();
  /** The new Build decides that in its own conversation. */
  const efforts = () =>
    buildsThere(at().from.mode) ? [] : effortsOf(using(), chosenModel(at().from));
  /** The logo says whose it is, so the name of the model is enough beside it. */
  const short = (p: AgentProvider) =>
    modelName(p.id, chosenModel(at().from)) ?? p.ownModel ?? calledIn(p, at().from.mode);
  const said = () => {
    const p = using();
    if (!p) return undefined;
    const who = fullName(p, chosenModel(at().from), at().from.mode);
    const how = efforts().length && ownEffort() ? `${who}, ${EFFORT(ownEffort())} effort` : who;
    return auto() ? `${how}, picked automatically` : how;
  };
  return (
    <button
      type="button"
      class="cv-provider cv-who"
      aria-haspopup="menu"
      aria-label={said()}
      title={said()}
      data-waiting={providers() ? undefined : ""}
      disabled={!providers()}
      onClick={(e) =>
        openMenu(e.currentTarget, "Provider", [
          ...providerItems(at()),
          ...effortItems(efforts(), ownEffort(), auto(), (one) => at().choose({ effort: one })),
        ])
      }
    >
      <Show
        when={using()}
        fallback={
          <span>
            {providers() ? "Provider" : providersError() ? "Unavailable" : "Finding assistants…"}
          </span>
        }
      >
        {(p) => (
          <>
            <ProviderMark id={p().id} />
            <span>{short(p())}</span>
            <Show when={efforts().length > 0 && ownEffort()}>
              {(how) => <small>{EFFORT(how())}</small>}
            </Show>
            <Show when={auto() && !ownEffort()}>
              <small>Auto</small>
            </Show>
          </>
        )}
      </Show>
      <Icon name="down" size={12} />
    </button>
  );
}

const upTo = (n: number) =>
  n === 1 ? "one at a time" : Number.isFinite(n) ? `up to ${n} at once` : "as many as it needs";

/** What a build may do and where it starts from. */
export function BuildOptions() {
  const using = chosenProvider;
  // From Browse it starts a conversation of its own in Build, which has all other choices.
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
    <Show
      when={!buildsThere("build")}
      fallback={
        <span>
          {settings()?.ai?.approvals === "all"
            ? "Asks before it changes a file or runs a command."
            : "Changes files in its project by itself, and asks before it runs commands."}
        </span>
      }
    >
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
    </Show>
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
