import { Show } from "solid-js";
import type { AgentProvider } from "../../lib/contracts";
import { Icon, openMenu } from "../../ui";
import {
  carryOn,
  chosenProvider,
  continuedRun,
  draft,
  patchDraft,
  providers,
  runs,
  undecidedRun,
} from "./state";
import { isActive } from "./turn";

/** Where a message goes, in words. */
const destination = (p: AgentProvider, model: string | null) => {
  const name = p.models.find((m) => m.id === model)?.name;
  return name ? `${p.name}, ${name}` : p.name;
};

/** Who answers, and with which model. */
export function ProviderPicker() {
  const using = chosenProvider;
  const choose = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(
      e.currentTarget,
      "Provider",
      (providers() ?? []).flatMap((p) => {
        const why = p.reason ?? (draft().mode === "build" ? null : p.readingReason);
        const pick = (model: string | null) => () => patchDraft({ provider: p.id, model });
        const current = using()?.id === p.id;
        return [
          { heading: p.name },
          ...(why
            ? [{ label: why, disabled: true, onSelect: () => {} }]
            : [
                {
                  label: "Its own default model",
                  checked: current && draft().model === null,
                  onSelect: pick(null),
                },
                ...p.models.map((m) => ({
                  label: m.name,
                  checked: current && draft().model === m.id,
                  onSelect: pick(m.id),
                })),
              ]),
        ];
      }),
    );

  return (
    <button
      type="button"
      class="cv-provider"
      aria-haspopup="menu"
      disabled={!providers()}
      onClick={choose}
    >
      <span>
        {using()
          ? destination(using() as AgentProvider, draft().model)
          : providers()
            ? "Provider"
            : "Checking…"}
      </span>
      <Icon name="down" size={12} />
    </button>
  );
}

/** What a build may do and where it starts from. */
export function BuildOptions() {
  const using = chosenProvider;
  return (
    <>
      <label title={using()?.helpersReason ?? undefined}>
        <input
          type="checkbox"
          disabled={!!using()?.helpersReason}
          checked={draft().helpers && !using()?.helpersReason}
          onChange={(e) => patchDraft({ helpers: e.currentTarget.checked })}
        />
        Can hand work to helpers
      </label>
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
      <Show
        when={undecidedRun()}
        fallback={
          <span>
            {using()?.id === "codex"
              ? "Works in a separate copy. Codex runs commands in a sandbox of its own, without asking you first."
              : "Works in a separate copy. Commands you allow still run with your own rights."}
          </span>
        }
      >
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
