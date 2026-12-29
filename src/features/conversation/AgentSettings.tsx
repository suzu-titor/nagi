import { createSignal, For, onMount, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import type { AgentProvider, RunMode } from "../../lib/contracts";
import { AppError } from "../../lib/ipc";
import { AI, type Ai, HELPER_LIMITS, MOST_BUILDS } from "../../lib/prefs/ai";
import { Button } from "../../ui";
import { Choice, Group, Row, Toggle } from "../settings/parts";
import { saveSection } from "../shell/data";
import { ProviderMark } from "./ProviderMark";
import { PLACES, placeWords } from "./place";
import { effortsOf, fullName, loadProviders, providers, whyNot } from "./state";
import { EFFORT } from "./words";
import "./settings.css";

const DAYS = [
  [0, "Never"],
  [3, "After 3 days"],
  [7, "After a week"],
  [14, "After 2 weeks"],
  [30, "After a month"],
] as const;
const upTo = (most: number) =>
  Array.from({ length: most }, (_, i) => ({ value: i + 1, label: String(i + 1) }));

/** A provider and its model are one choice, because a model belongs to one provider. */
const key = (provider: string | null, model: string | null) =>
  provider ? `${provider}/${model ?? ""}` : "";

function Who(props: {
  mode: RunMode;
  label: string;
  note?: string;
  provider: string | null;
  model: string | null;
  set: (provider: string | null, model: string | null) => void;
}) {
  const options = () => {
    const list = (providers() ?? [])
      .filter((p) => whyNot(p, props.mode) === null)
      .flatMap((p) => [
        { value: key(p.id, null), label: p.name },
        ...p.models.map((m) => ({ value: key(p.id, m.id), label: fullName(p, m.id) })),
      ]);
    const now = key(props.provider, props.model);
    // A choice that can't be used right now stays visible, so it is clear what is wrong.
    const kept =
      now === "" || list.some((o) => o.value === now)
        ? []
        : [{ value: now, label: `${nameOf(props.provider)}, not available now` }];
    return [{ value: "", label: "The first that is ready" }, ...list, ...kept];
  };
  const nameOf = (id: string | null) => providers()?.find((p) => p.id === id)?.name ?? id ?? "";
  return (
    <Choice
      label={props.label}
      note={props.note}
      also="provider model assistant Claude Codex Grok Kimi"
      value={key(props.provider, props.model)}
      options={options()}
      set={(value) => {
        const [provider = "", ...model] = value.split("/");
        props.set(provider || null, model.join("/") || null);
      }}
    />
  );
}

function ProviderRow(props: { provider: AgentProvider }) {
  const p = () => props.provider;
  const said = () => {
    if (!p().available) return p().reason ?? "Not ready.";
    const limits = [p().readingReason, whyNot(p(), "build"), p().helpersReason].filter(Boolean);
    return limits.length > 0 ? limits.join(" ") : "Can answer, build and lead helpers.";
  };
  return (
    <Row label={p().name} note={said()} also="installed version ready">
      <span class="ag-ready">
        <ProviderMark id={p().id} />
        {p().available ? (p().version ?? "Ready") : "Not available"}
      </span>
    </Row>
  );
}

/** Who answers and builds, how much may happen at once, and what waits for the person. */
export function AgentSettings() {
  const ai = (): Ai => settings()?.ai ?? AI;
  const save = (patch: Partial<Ai>) => void saveSection("ai", patch);
  const [checking, setChecking] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  const check = async () => {
    setChecking(true);
    setProblem(null);
    try {
      await loadProviders();
    } catch (e) {
      setProblem(e instanceof AppError ? e.message : "Couldn't look for assistants. Try again.");
    } finally {
      setChecking(false);
    }
  };
  onMount(() => {
    if (!providers()) void check();
  });
  /** Every level any of them knows. One that a model lacks is left out when it answers. */
  const efforts = () => {
    const known = (providers() ?? []).flatMap((p) => [
      ...effortsOf(p, null),
      ...p.models.flatMap((m) => m.efforts),
    ]);
    const all = new Set([...known, ...(ai().effort ? [ai().effort as string] : [])]);
    return ["low", "medium", "high", "xhigh", "max"].filter((e) => all.has(e));
  };

  return (
    <>
      <Group title="Assistants on this computer">
        <For each={providers() ?? []}>{(p) => <ProviderRow provider={p} />}</For>
        <Row
          label="Installed or signed in just now?"
          note={problem() ?? "Nagi uses the sign-in you already have in each of them."}
        >
          <Button disabled={checking()} onClick={() => void check()}>
            {checking() ? "Checking…" : "Check again"}
          </Button>
        </Row>
      </Group>
      <Group title="New messages start with">
        <Who
          mode="ask"
          label="Questions go to"
          provider={ai().askProvider}
          model={ai().askModel}
          set={(askProvider, askModel) => save({ askProvider, askModel })}
        />
        <Who
          mode="build"
          label="Builds go to"
          provider={ai().buildProvider}
          model={ai().buildModel}
          set={(buildProvider, buildModel) => save({ buildProvider, buildModel })}
        />
        <Choice
          label="Effort"
          note="How long it thinks before it answers. Used where the chosen model knows the level."
          also="thinking reasoning"
          value={ai().effort ?? ""}
          options={[
            { value: "", label: EFFORT(null) },
            ...efforts().map((value) => ({ value, label: EFFORT(value) })),
          ]}
          set={(effort) => save({ effort: effort || null })}
        />
      </Group>
      <Group title="Building">
        <Choice
          label="Wait for you before"
          note={
            ai().approvals === "auto"
              ? "Commands of every new build run with your own rights, without asking."
              : "Each conversation can have its own choice."
          }
          also="approval permission ask allow autopilot access"
          value={ai().approvals}
          options={[
            { value: "edits", label: "Commands" },
            { value: "all", label: "Commands and changes to files" },
            { value: "auto", label: "Nothing (full autopilot)" },
          ]}
          set={(approvals) => save({ approvals })}
        />
        <Choice
          label="Work in"
          note={`${placeWords(ai().place)?.says} You can choose for each new conversation. What comes from Browse or Research starts in Nagi's copy.`}
          also="place folder worktree copy checkout branch"
          value={ai().place}
          options={PLACES.map(({ value, label }) => ({ value, label }))}
          set={(place) => save({ place })}
        />
        <Choice
          label="Messages while a build works"
          note={`${ai().sendWith === "ctrl" ? "Ctrl+Shift+Enter" : "Ctrl+Enter"} does the other one.`}
          also="queue steer follow up wait"
          value={ai().followUp}
          options={[
            { value: "queue", label: "Wait until it is done" },
            { value: "steer", label: "Reach it at once" },
          ]}
          set={(followUp) => save({ followUp })}
        />
        <Choice
          label="Send in Build with"
          note={
            ai().sendWith === "ctrl" ? "Enter starts a new line." : "Shift+Enter starts a new line."
          }
          also="key keyboard enter return new line"
          value={ai().sendWith}
          options={[
            { value: "enter", label: "Enter" },
            { value: "ctrl", label: "Ctrl+Enter" },
          ]}
          set={(sendWith) => save({ sendWith })}
        />
        <Choice
          label="Steps shown during a build"
          note="Hide routine tool calls or keep only the final reply."
          also="activity log verbosity zen tool calls steps"
          value={ai().activityLog}
          options={[
            { value: "all", label: "All steps" },
            { value: "errors", label: "Hide successful steps" },
            { value: "none", label: "Hide all steps" },
          ]}
          set={(activityLog) => save({ activityLog })}
        />
        <Choice
          label="Builds at once"
          note="More wait for a free place."
          also="parallel limit"
          value={ai().builds}
          options={upTo(MOST_BUILDS)}
          set={(builds) => save({ builds })}
        />
        <Toggle
          label="Let builds hand work to helpers"
          note="You can change this for each message."
          also="delegation agents subagents"
          on={ai().helpers}
          set={(helpers) => save({ helpers })}
        />
        <Show when={ai().helpers}>
          <Choice
            label="Helpers at once"
            note="More helpers use up your plan faster."
            also="parallel limit delegation"
            value={ai().helpersAtOnce}
            options={[
              { value: 0, label: "No limit" },
              ...[...new Set([...HELPER_LIMITS, ai().helpersAtOnce])]
                .filter(Boolean)
                .sort((a, b) => a - b)
                .map((value) => ({ value, label: String(value) })),
            ]}
            set={(helpersAtOnce) => save({ helpersAtOnce })}
          />
        </Show>
      </Group>
      <Group title="Conversations">
        <Toggle
          label="Tell me when a conversation finishes"
          note="Also when one fails or needs permission. Never about the one you are looking at. While Nagi is behind other windows, Windows shows it too."
          also="notification notice alert toast done"
          on={ai().notices}
          set={(notices) => save({ notices })}
        />
        <Toggle
          label="Show requests wherever you are"
          note="When a build needs a yes or no, it asks in the corner of the window, and you can answer there."
          also="permission approval popup ask allow"
          on={ai().requests}
          set={(requests) => save({ requests })}
        />
        <Toggle
          label="Play a sound when a build needs you"
          also="permission chime ding notification"
          on={ai().sound}
          set={(sound) => save({ sound })}
        />
        <Choice
          label="Settle quiet conversations"
          note="Never those that are pinned, unread or waiting for you. A new message brings one back."
          also="archive old clean up"
          value={ai().settleAfterDays}
          options={[
            ...DAYS.map(([value, label]) => ({ value, label })),
            ...(DAYS.some(([d]) => d === ai().settleAfterDays)
              ? []
              : [
                  {
                    value: ai().settleAfterDays as 0,
                    label: `After ${ai().settleAfterDays} days`,
                  },
                ]),
          ]}
          set={(settleAfterDays) => save({ settleAfterDays })}
        />
      </Group>
    </>
  );
}
