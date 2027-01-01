import { onMount, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import type { RunMode } from "../../lib/contracts";
import { AI, type Ai, HELPER_LIMITS, MOST_BUILDS } from "../../lib/prefs/ai";
import { ProvidersList } from "../providers";
import { calledIn, defaultOf } from "../providers/names";
import { Choice, Group, Toggle } from "../settings/parts";
import { saveSection } from "../shell/data";
import { newBuild } from "../t3";
import { BuildSettingsRow } from "../t3/SettingsRow";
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
        { value: key(p.id, null), label: defaultOf(p, props.mode) },
        ...p.models.map((m) => ({ value: key(p.id, m.id), label: fullName(p, m.id, props.mode) })),
      ]);
    const now = key(props.provider, props.model);
    // A choice that can't be used right now stays visible, so it is clear what is wrong.
    const kept =
      now === "" || list.some((o) => o.value === now)
        ? []
        : [{ value: now, label: `${nameOf(props.provider)}, not available now` }];
    return [{ value: "", label: "The first that is ready" }, ...list, ...kept];
  };
  const nameOf = (id: string | null) => {
    const p = providers()?.find((one) => one.id === id);
    return p ? calledIn(p, props.mode) : (id ?? "");
  };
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

/** What only Nagi's earlier Build goes by, in copies made without the new one. */
function EarlierBuild(props: { ai: Ai; save: (patch: Partial<Ai>) => void }) {
  return (
    <>
      <Choice
        label="Work in"
        note={`${placeWords(props.ai.place)?.says} You can choose for each new conversation. What comes from Browse or Research starts in Nagi's copy.`}
        also="place folder worktree copy checkout branch"
        value={props.ai.place}
        options={PLACES.map(({ value, label }) => ({ value, label }))}
        set={(place) => props.save({ place })}
      />
      <Choice
        label="Messages while a build works"
        note={`${props.ai.sendWith === "ctrl" ? "Ctrl+Shift+Enter" : "Ctrl+Enter"} does the other one.`}
        also="queue steer follow up wait"
        value={props.ai.followUp}
        options={[
          { value: "queue", label: "Wait until it is done" },
          { value: "steer", label: "Reach it at once" },
        ]}
        set={(followUp) => props.save({ followUp })}
      />
      <Choice
        label="Send in Build with"
        note={
          props.ai.sendWith === "ctrl"
            ? "Enter starts a new line."
            : "Shift+Enter starts a new line."
        }
        also="key keyboard enter return new line"
        value={props.ai.sendWith}
        options={[
          { value: "enter", label: "Enter" },
          { value: "ctrl", label: "Ctrl+Enter" },
        ]}
        set={(sendWith) => props.save({ sendWith })}
      />
      <Choice
        label="Steps shown during a build"
        note="Hide routine tool calls or keep only the final reply."
        also="activity log verbosity zen tool calls steps"
        value={props.ai.activityLog}
        options={[
          { value: "all", label: "All steps" },
          { value: "errors", label: "Hide successful steps" },
          { value: "none", label: "Hide all steps" },
        ]}
        set={(activityLog) => props.save({ activityLog })}
      />
      <Choice
        label="Builds at once"
        note="More wait for a free place."
        also="parallel limit"
        value={props.ai.builds}
        options={upTo(MOST_BUILDS)}
        set={(builds) => props.save({ builds })}
      />
      <Toggle
        label="Let builds hand work to helpers"
        note="You can change this for each message."
        also="delegation agents subagents"
        on={props.ai.helpers}
        set={(helpers) => props.save({ helpers })}
      />
      <Show when={props.ai.helpers}>
        <Choice
          label="Helpers at once"
          note="More helpers use up your plan faster."
          also="parallel limit delegation"
          value={props.ai.helpersAtOnce}
          options={[
            { value: 0, label: "No limit" },
            ...[...new Set([...HELPER_LIMITS, props.ai.helpersAtOnce])]
              .filter(Boolean)
              .sort((a, b) => a - b)
              .map((value) => ({ value, label: String(value) })),
          ]}
          set={(helpersAtOnce) => props.save({ helpersAtOnce })}
        />
      </Show>
    </>
  );
}

/** Who answers and builds, how much may happen at once, and what waits for the person. */
export function AgentSettings() {
  const ai = (): Ai => settings()?.ai ?? AI;
  const save = (patch: Partial<Ai>) => void saveSection("ai", patch);
  onMount(() => {
    if (!providers()) void loadProviders().catch(() => {});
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
        <ProvidersList noteFor={(p) => whyNot(p, "build")} />
      </Group>
      <Group title="New messages start with">
        <Who
          mode="ask"
          label="Questions go to"
          note="Research uses this model. In Browse, Nagi takes a fast one of the same assistant and a smarter one when a chat gets harder, unless you choose one in the message box."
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
          note={
            newBuild()
              ? "How long it thinks in Research. Browse picks this by itself, and Build has its own in each conversation."
              : "How long it thinks before it answers, where the chosen model knows the level. Browse picks this by itself."
          }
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
              ? "Commands of every new build run with your own rights, without asking. A build started from Browse or Research still asks before commands."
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
        <Show when={newBuild()} fallback={<EarlierBuild ai={ai()} save={save} />}>
          <BuildSettingsRow
            label="Everything else about building"
            note="Where builds work, how messages are sent and what is shown is set in Build itself."
            also="work in place folder worktree copy queue steer follow up send enter steps activity helpers subagents model"
            page="general"
          />
          <BuildSettingsRow
            label="Other computers"
            note="Build on another computer of yours that runs T3 Code. It is paired once, with a link from there, and its projects then stand in your list."
            also="remote connect machine server environment pair tailscale ssh laptop t3"
            page="connections"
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
          note={`Never those that are pinned, unread or waiting for you. A new message brings one back.${
            newBuild() ? " Build has its own choice for its conversations." : ""
          }`}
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
