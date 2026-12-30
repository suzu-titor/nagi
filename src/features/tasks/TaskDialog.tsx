import { createSignal, createUniqueId, For, type JSX, onMount, Show } from "solid-js";
import { settings, workspaces } from "../../lib/app-state";
import type { WorkPlace } from "../../lib/commands/build";
import type { TaskPlan } from "../../lib/commands/tasks";
import type { AgentProvider, Permission } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { AI } from "../../lib/prefs/ai";
import { Button, Dialog } from "../../ui";
import { shell } from "../conversation/page";
import { asks, PERMISSIONS, permissionWords } from "../conversation/permission";
import { PLACES, placeWords } from "../conversation/place";
import { projectDefaults } from "../conversation/project-defaults";
import { effortsOf, fastOf, fullName, loadProviders, providers } from "../conversation/state";
import { EFFORT, firstLine } from "../conversation/words";
import { defaultOf } from "../providers/names";
import { editing, loadTasks, projects, setEditing } from "./state";
import { WhenChoice } from "./WhenChoice";
import { dayAndTime, nextOf } from "./when";

type Kind = WorkPlace["kind"];

function Line(props: { label: string; children: JSX.Element; note?: JSX.Element }) {
  const id = createUniqueId();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would not lay out as a row
    <div class="sched-row" role="group" aria-labelledby={id}>
      <span id={id}>{props.label}</span>
      <div>
        {props.children}
        <Show when={props.note}>
          <p>{props.note}</p>
        </Show>
      </div>
    </div>
  );
}

function Pick<T extends string>(props: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  set: (value: T) => void;
  note?: JSX.Element;
}) {
  return (
    <Line label={props.label} note={props.note}>
      <select
        class="ui-select"
        aria-label={props.label}
        onChange={(e) => {
          const chosen = props.options[e.currentTarget.selectedIndex];
          if (chosen) props.set(chosen.value);
        }}
      >
        <For each={props.options}>
          {(o) => <option selected={o.value === props.value}>{o.label}</option>}
        </For>
      </select>
    </Line>
  );
}

function Form(props: { plan: TaskPlan }) {
  const [plan, setPlan] = createSignal(props.plan);
  const [problem, setProblem] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const patch = (next: Partial<TaskPlan>) => {
    setProblem(null);
    setPlan((now) => ({ ...now, ...next }));
  };
  onMount(() => {
    if (!providers()) void loadProviders().catch(() => {});
  });

  const project = () => workspaces().find((w) => w.id === plan().workspaceId);
  const who = () => providers()?.find((p) => p.id === plan().provider);
  const builders = () => {
    const list = (providers() ?? [])
      .filter((p) => p.available)
      .flatMap((p) => [
        { value: `${p.id}/`, label: defaultOf(p, "build") },
        ...p.models.map((m) => ({ value: `${p.id}/${m.id}`, label: fullName(p, m.id) })),
      ]);
    const now = `${plan().provider}/${plan().model ?? ""}`;
    if (list.some((o) => o.value === now)) return list;
    const name = who()?.name ?? plan().provider;
    return [{ value: now, label: `${name}, not available now` }, ...list];
  };
  const chooseBuilder = (value: string) => {
    const at = value.indexOf("/");
    const provider = value.slice(0, at) as AgentProvider["id"];
    const model = value.slice(at + 1) || null;
    const known = effortsOf(
      providers()?.find((p) => p.id === provider),
      model,
    );
    const effort = plan().effort;
    patch({
      ...{ provider, model, fast: null },
      effort: effort && known.includes(effort) ? effort : null,
    });
  };

  const own = () => projectDefaults(plan().workspaceId);
  const usualMay = () => own()?.defaultPermission ?? settings()?.ai?.approvals ?? AI.approvals;
  const may = () => plan().permission ?? usualMay();
  /** It could not start as it stands. */
  const cannot = () => {
    const p = who();
    if (project() && !project()?.trusted) return "untrusted" as const;
    if (p && may() === "all" && !p.asksEdits) {
      return `${p.name} can't ask before it changes a file. Choose another permission or another assistant.`;
    }
    return null;
  };
  const askTrust = () => {
    const target = project();
    if (target) shell().trust(target);
  };
  const next = () => nextOf(plan().when);
  const ready = () =>
    plan().text.trim() !== "" && !!project() && next() !== null && !cannot() && !saving();
  const usualPlace = () => own()?.defaultPlace ?? settings()?.ai?.place ?? AI.place;

  const save = async (e?: Event) => {
    e?.preventDefault();
    if (!ready()) return;
    setSaving(true);
    try {
      await call("task_save", { plan: plan() });
      await loadTasks();
      setEditing(null);
    } catch (error) {
      setProblem(error instanceof AppError ? error.message : "Couldn't save the task. Try again.");
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      size="medium"
      title={plan().id ? "Edit task" : "New scheduled task"}
      onClose={() => setEditing(null)}
      footer={
        <>
          <Button kind="quiet" onClick={() => setEditing(null)}>
            Cancel
          </Button>
          <Button kind="primary" disabled={!ready()} onClick={() => void save()}>
            {plan().id ? "Save changes" : "Create task"}
          </Button>
        </>
      }
    >
      <form class="sched-form" onSubmit={save}>
        <textarea
          class="ui-field sched-text"
          aria-label="What should be done"
          placeholder="What should be done each time?"
          rows={4}
          autofocus
          value={plan().text}
          onInput={(e) => patch({ text: e.currentTarget.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.ctrlKey) void save(e);
          }}
        />
        <Line
          label="Starts"
          note={
            next() === null
              ? plan().when.kind === "once"
                ? "That time has passed. Choose a later one."
                : "Choose at least one day."
              : `Next start ${dayAndTime(next() as number)}, if Nagi is open then.`
          }
        >
          <WhenChoice value={plan().when} set={(when) => patch({ when })} />
        </Line>
        <Line label="Name">
          <input
            type="text"
            class="ui-field sched-name"
            aria-label="Name"
            maxlength={120}
            placeholder={firstLine(plan().text, 40) || "Taken from the first line"}
            value={plan().title}
            onInput={(e) => patch({ title: e.currentTarget.value })}
          />
        </Line>
        <Pick
          label="Project"
          value={plan().workspaceId}
          options={projects().map((p) => ({ value: p.id, label: p.name }))}
          set={(workspaceId) => patch({ workspaceId })}
          note={
            cannot() === "untrusted" ? (
              <>
                This project may not run anything yet.{" "}
                <button type="button" class="sched-link" onClick={askTrust}>
                  Trust it…
                </button>
              </>
            ) : projects().length === 0 ? (
              "Open a project in Build first."
            ) : undefined
          }
        />
        <Pick
          label="Builds with"
          value={`${plan().provider}/${plan().model ?? ""}`}
          options={builders()}
          set={chooseBuilder}
        />
        <Show when={effortsOf(who(), plan().model).length > 0}>
          <Pick
            label="Effort"
            value={plan().effort ?? ""}
            options={[null, ...effortsOf(who(), plan().model)].map((e) => ({
              value: e ?? "",
              label: EFFORT(e),
            }))}
            set={(effort) => patch({ effort: effort || null })}
          />
        </Show>
        <Show when={fastOf(who(), plan().model)}>
          {(fast) => (
            <Pick
              label="Speed"
              value={(plan().fast ?? fast().usual) ? "fast" : "usual"}
              options={[
                { value: "usual", label: "Standard" },
                { value: "fast", label: "Fast" },
              ]}
              set={(speed) => patch({ fast: speed === "fast" })}
              note={fast().note}
            />
          )}
        </Show>
        <Show when={asks(who())}>
          <Pick<Permission | "">
            label="Permission"
            value={plan().permission ?? ""}
            options={[
              { value: "", label: `Default: ${permissionWords(usualMay())?.label}` },
              ...PERMISSIONS,
            ]}
            set={(permission) => patch({ permission: permission || null })}
            note={
              cannot() && cannot() !== "untrusted"
                ? cannot()
                : may() === "auto"
                  ? permissionWords("auto")?.says
                  : "It waits for your answer, as any build does."
            }
          />
        </Show>
        <Pick<Kind | "">
          label="Works in"
          value={plan().place?.kind ?? ""}
          options={[{ value: "", label: `Default: ${placeWords(usualPlace())?.label}` }, ...PLACES]}
          set={(kind) =>
            patch({
              place: !kind
                ? null
                : kind === "worktree"
                  ? { kind, branch: null, base: null, path: null }
                  : { kind },
            })
          }
        />
        <Pick
          label="Conversation"
          value={plan().sameThread ? "same" : "new"}
          options={[
            { value: "new", label: "A new one each time" },
            { value: "same", label: "Always the same one" },
          ]}
          set={(value) => patch({ sameThread: value === "same" })}
          note={plan().sameThread ? "It remembers what it did before." : undefined}
        />
        <Show when={problem()}>
          <p class="sched-problem" role="alert">
            {problem()}
          </p>
        </Show>
      </form>
    </Dialog>
  );
}

/** Writing a task, over whatever is on screen. */
export function TaskDialog() {
  return (
    <Show when={editing()} keyed>
      {(plan) => <Form plan={plan} />}
    </Show>
  );
}
