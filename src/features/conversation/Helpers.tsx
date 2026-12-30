import { createSignal, For, onMount, Show } from "solid-js";
import type { AgentRun, Thread } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { Button, Icon } from "../../ui";
import type { ConversationProps } from "./Conversation";
import { Proposal } from "./Proposal";
import { Reply } from "./Reply";
import { chosenEffort, chosenModel, chosenProvider, threadId } from "./state";
import { isActive } from "./turn";
import { firstLine, REVIEW, STATE } from "./words";

export interface Helper {
  thread: Thread;
  runs: AgentRun[];
}

/** A turning ring, a still ring, a check or a cross. The word beside it says the same. */
export function Glyph(props: { state: AgentRun["state"] }) {
  const shape = () =>
    ({
      queued: "ring",
      running: "turning",
      waiting: "ring",
      done: "check",
      failed: "cross",
      cancelled: "cross",
      interrupted: "cross",
    })[props.state];
  return (
    <svg class="cv-glyph" data-shape={shape()} viewBox="0 0 16 16" aria-hidden="true">
      <Show when={shape() === "ring"}>
        <circle cx="8" cy="8" r="5" />
      </Show>
      <Show when={shape() === "turning"}>
        <path d="M13 8a5 5 0 1 1-5-5" />
      </Show>
      <Show when={shape() === "check"}>
        <path d="m3.4 8.5 3 2.9 6.2-6.7" />
      </Show>
      <Show when={shape() === "cross"}>
        <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" />
      </Show>
    </svg>
  );
}

export function HelperList(props: {
  title: string;
  helpers: Helper[];
  nameOf: (runId: string) => string;
  surface: ConversationProps;
  build?: boolean;
  onOpenFile?: (path: string, line: number | null) => void;
  onOpenDiff?: (runId: string) => void;
}) {
  const working = () => props.helpers.flatMap((h) => h.runs).filter((r) => isActive(r.state));
  return (
    <section class="cv-helpers" aria-label={props.title}>
      <header>
        <h3>{props.title}</h3>
        <Show when={working().length > 1}>
          <button
            type="button"
            class="cv-link"
            onClick={() => {
              for (const r of working()) void call("agent_cancel", { runId: r.id }).catch(() => {});
            }}
          >
            Stop all
          </button>
        </Show>
      </header>
      <For each={props.helpers}>
        {(h) => (
          <HelperRow
            helper={h}
            nameOf={props.nameOf}
            surface={props.surface}
            build={props.build}
            onOpenFile={props.onOpenFile}
            onOpenDiff={props.onOpenDiff}
          />
        )}
      </For>
    </section>
  );
}

/** One piece of work that was handed over. Opens in place, so nothing is lost from view. */
function HelperRow(props: {
  helper: Helper;
  nameOf: (runId: string) => string;
  surface: ConversationProps;
  build?: boolean;
  onOpenFile?: (path: string, line: number | null) => void;
  onOpenDiff?: (runId: string) => void;
}) {
  const run = () => props.helper.runs.at(-1);
  const [open, setOpen] = createSignal(false);
  const word = () => {
    const r = run();
    if (!r) return "";
    return (r.state === "done" && REVIEW[r.review]) || STATE[r.state];
  };
  const needsYou = () => run()?.state === "waiting" || run()?.review === "open";
  return (
    <div class="cv-helper">
      <button type="button" aria-expanded={open()} onClick={() => setOpen((v) => !v)}>
        <Show when={run()}>{(r) => <Glyph state={r().state} />}</Show>
        <span>{props.helper.thread.title}</span>
        <small data-needs-you={needsYou() ? "" : undefined}>{word()}</small>
        <Icon name={open() ? "down" : "right"} size={12} />
      </button>
      <Show when={open()}>
        <div class="cv-helper-body">
          <For each={props.helper.runs}>
            {(r) => (
              <>
                <p class="cv-task">{r.text}</p>
                <Reply
                  run={r}
                  onOpenUrl={props.surface.onOpenUrl}
                  build={props.build}
                  onOpenFile={props.onOpenFile}
                  onOpenDiff={props.onOpenDiff}
                />
                <Show when={r.message}>{(m) => <p class="cv-state">{m()}</p>}</Show>
                <Show when={isActive(r.state)}>
                  <div class="cv-actions">
                    <Button
                      onClick={() => void call("agent_cancel", { runId: r.id }).catch(() => {})}
                    >
                      Stop this helper
                    </Button>
                  </div>
                </Show>
                <Show when={!isActive(r.state) && r.review === "open"}>
                  <Proposal
                    run={r}
                    nameOf={props.nameOf}
                    onHandled={() => props.surface.onProjectChanged?.()}
                    onPreview={props.surface.onPreview}
                  />
                </Show>
              </>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

const TASKS = [
  {
    label: "Write tests",
    text: "Write tests for these changes. Change only test files, run them, and report what they cover.",
  },
  {
    label: "Review",
    text: "Review these changes for mistakes, missing cases and anything unclear. Do not edit any files. List what you find, most serious first.",
  },
];

/** Hands a task over by hand. The helper starts from the changes made so far. */
export function HandOver(props: { run: AgentRun; onDone: () => void }) {
  const [task, setTask] = createSignal("");
  const [problem, setProblem] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  let box!: HTMLTextAreaElement;
  onMount(() => box.focus());
  const start = async () => {
    const id = threadId();
    const provider = chosenProvider();
    const text = task().trim();
    if (!id || !provider || !text || busy()) return;
    setBusy(true);
    setProblem(null);
    try {
      await call("agent_delegate", {
        threadId: id,
        title: TASKS.find((t) => t.text === text)?.label ?? firstLine(text),
        task: text,
        provider: provider.id,
        model: chosenModel(),
        effort: chosenEffort(),
        shareRunId: props.run.review === "open" ? props.run.id : null,
      });
      props.onDone();
    } catch (e) {
      setProblem(e instanceof AppError ? e.message : "The helper didn't start. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      class="cv-handover"
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        props.onDone();
      }}
    >
      <p>
        A helper works in its own copy
        {props.run.review === "open" ? ", starting from these changes" : " of the project"}. It sees
        only this task, not the conversation.
      </p>
      <div class="cv-links">
        <For each={TASKS}>
          {(t) => (
            <button type="button" class="cv-link" onClick={() => setTask(t.text)}>
              {t.label}
            </button>
          )}
        </For>
      </div>
      <textarea
        ref={box}
        class="ui-field"
        rows={3}
        aria-label="Task for the helper"
        placeholder="What should the helper do?"
        value={task()}
        onInput={(e) => setTask(e.currentTarget.value)}
      />
      <Show when={problem()}>
        <p role="alert" class="cv-notice">
          {problem()}
        </p>
      </Show>
      <div class="cv-actions">
        <Button
          type="submit"
          kind="primary"
          disabled={!task().trim() || !chosenProvider() || busy()}
        >
          Start helper
        </Button>
        <Button kind="quiet" onClick={() => props.onDone()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
