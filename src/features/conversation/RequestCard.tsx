import {
  type Accessor,
  createEffect,
  createMemo,
  createSignal,
  type JSX,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
} from "solid-js";
import type { WorkPlace } from "../../lib/commands/build";
import type { T3Question } from "../../lib/commands/t3";
import type { AgentQuestion, OpenQuestion } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { Button, Icon, IconButton, openMenu } from "../../ui";
import { Choices } from "./Choices";
import { setAnswer } from "./state";
import { approvalTitle, wants } from "./words";
import "./request.css";

/** A request that has just moved under the pointer cannot be answered at once. */
const SETTLE = 500;
/** More lines than this do not fit on the card at once. */
const LONG = 9;
const MAX_SAID = 4_000;

type Asked = Pick<AgentQuestion, "requestId"> & Pick<OpenQuestion, "service">;

/** Answers for what waits in one place, each sent once. */
export function useAnswers(waiting: Accessor<readonly Asked[]>) {
  const [settled, setSettled] = createSignal(false);
  // As a memo, or looking at the same ones again would lock them again.
  const which = createMemo(() =>
    waiting()
      .map((q) => q.requestId)
      .join(),
  );
  createEffect(
    on(which, () => {
      setSettled(false);
      const wait = setTimeout(() => setSettled(true), SETTLE);
      onCleanup(() => clearTimeout(wait));
    }),
  );
  const [problem, setProblem] = createSignal<{ id: string; text: string } | null>(null);
  const [answering, setAnswering] = createSignal<ReadonlySet<string>>(new Set());
  const sending = (id: string) => answering().has(id);
  const locked = (id: string) => !settled() || sending(id);

  /** True once the answer has arrived. */
  const send = async (
    id: string,
    work: () => Promise<unknown>,
    held = locked(id),
  ): Promise<boolean> => {
    if (held) return false;
    setAnswering((now) => new Set(now).add(id));
    setProblem(null);
    try {
      await work();
      return true;
    } catch (e) {
      const text = e instanceof AppError ? e.message : "Try again.";
      setProblem({ id, text: `Your answer didn't arrive. ${text}` });
      return false;
    } finally {
      setAnswering((now) => new Set([...now].filter((x) => x !== id)));
    }
  };
  const inService = (id: string) => waiting().some((q) => q.requestId === id && q.service);
  return {
    locked,
    sending,
    problem: (id: string) => (problem()?.id === id ? problem()?.text : undefined),
    /** Words go with a no: they are what to do instead. */
    answer: (runId: string, id: string, allow: boolean, said?: string) =>
      send(
        id,
        async () => {
          if (inService(id)) {
            const about = { threadId: runId, requestId: id, answers: null };
            return call("t3_answer", { ...about, allow, said: said ?? null });
          }
          await call("agent_respond", { runId, requestId: id, allow, ...(said ? { said } : {}) });
          setAnswer(runId, id, allow ? "allowed" : "refused", said ?? null);
        },
        // Whoever wrote it meant this request, also when another one arrives just now.
        said ? sending(id) : locked(id),
      ),
    /** What was chosen, by question. */
    choose: (threadId: string, requestId: string, answers: Record<string, string | string[]>) =>
      send(requestId, () =>
        call("t3_answer", { threadId, requestId, answers, allow: null, said: null }),
      ),
    /** Allows this and whatever the build asks from here on. */
    letGo: (runId: string, id: string) =>
      send(id, () => call("agent_permission", { runId, permission: "auto" })),
    /** Cancels the running build instead of answering. */
    cancel: (runId: string, id: string) => send(id, () => call("agent_cancel", { runId })),
  };
}
export type Answers = ReturnType<typeof useAnswers>;

/** Where it would happen, which is what decides how careful a yes has to be. */
export function whereabouts(place: WorkPlace | null | undefined, project: string) {
  if (place?.kind === "project") return ` in ${project}`;
  if (place?.kind === "worktree")
    return place.branch ? ` in ${project}, on ${place.branch}` : ` in a worktree of ${project}`;
  return place?.kind === "copy" ? ` in its copy of ${project}` : ` for ${project}`;
}

/** One request: what is asked, in full, and every way to answer it. */
export function RequestCard(props: {
  question: AgentQuestion & { runId: string } & Pick<OpenQuestion, "service">;
  /** Leads to its conversation, for what can only be answered there. */
  onOpen?: (() => void) | undefined;
  /** Who asks. */
  asker: string;
  project: string | undefined;
  /** Where its build works. Unknown for one from before Nagi recorded it. */
  place?: WorkPlace | null | undefined;
  answers: Answers;
  /** After an answer has arrived. */
  onAnswered?: () => void;
  /** Stands in for the plain name of who asks. */
  name?: JSX.Element;
  /** Shown inline inside a Build turn, below the step that asked. */
  inline?: boolean;
}) {
  let box!: HTMLTextAreaElement;
  const id = () => props.question.requestId;
  const runId = () => props.question.runId;
  const [writing, setWriting] = createSignal(false);
  const [said, setSaid] = createSignal("");
  const locked = () => props.answers.locked(id());
  const asks = (): T3Question[] | null => props.question.service?.questions ?? null;
  const lines = () => props.question.detail.split("\n").length;
  const done = (work: Promise<boolean>) =>
    void work.then((arrived) => arrived && props.onAnswered?.());
  const answer = (allow: boolean, words?: string) =>
    done(props.answers.answer(runId(), id(), allow, words));
  const tell = () => said().trim() && answer(false, said().trim());

  const openMore = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    openMenu(e.currentTarget, "More approval actions", [
      {
        label: "Always allow in this build",
        icon: "shield",
        disabled: locked(),
        onSelect: () => done(props.answers.letGo(runId(), id())),
      },
      {
        label: "Decline with instructions…",
        icon: "edit",
        onSelect: () => {
          setWriting(true);
          requestAnimationFrame(() => box?.focus());
        },
      },
      {
        label: "Cancel run",
        icon: "stop",
        danger: true,
        disabled: locked(),
        onSelect: () => done(props.answers.cancel(runId(), id())),
      },
    ]);
  };

  return (
    <Show
      when={props.inline}
      fallback={
        // biome-ignore lint/a11y/useSemanticElements: a fieldset would need a legend in the box
        <div class="cv-ask" role="group" tabIndex={-1} aria-label={`${props.asker} asks`}>
          <p>
            {props.name ?? <strong>{props.asker}</strong>}{" "}
            {asks() ? "asks you" : wants(props.question.name)}
            <Show when={props.project}>{(name) => <>{whereabouts(props.place, name())}</>}</Show>
          </p>
          <Show when={props.question.detail}>{(detail) => <pre>{detail()}</pre>}</Show>
          <Show when={lines() > LONG}>
            <p class="cv-hint">{lines()} lines. Scroll to read all of them.</p>
          </Show>
          <Show when={props.answers.problem(id())}>{(text) => <p role="alert">{text()}</p>}</Show>
          <Switch>
            <Match when={props.question.service?.there}>
              <p class="cv-hint">Only Build can show all of this.</p>
              <div class="cv-actions">
                <Button kind="primary" onClick={() => props.onOpen?.()}>
                  Open in Build
                </Button>
              </div>
            </Match>
            <Match when={asks()}>
              {(all) => (
                <Choices
                  questions={all()}
                  locked={locked()}
                  onAnswer={(answers) => done(props.answers.choose(runId(), id(), answers))}
                />
              )}
            </Match>
            <Match when={true}>
              <Show
                when={writing()}
                fallback={
                  <div class="cv-actions">
                    <Button kind="primary" disabled={locked()} onClick={() => answer(true)}>
                      Allow once
                    </Button>
                    <Button disabled={locked()} onClick={() => answer(false)}>
                      Don't allow
                    </Button>
                    <Button
                      kind="quiet"
                      onClick={() => {
                        setWriting(true);
                        box.focus();
                      }}
                    >
                      Say something else
                    </Button>
                  </div>
                }
              >
                <textarea
                  ref={box}
                  rows={2}
                  maxLength={MAX_SAID}
                  aria-label="What it should do instead"
                  placeholder="What should it do instead?"
                  value={said()}
                  onInput={(e) => setSaid(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
                      e.preventDefault();
                      tell();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setWriting(false);
                    }
                  }}
                />
                <div class="cv-actions">
                  <Button
                    kind="primary"
                    disabled={props.answers.sending(id()) || !said().trim()}
                    onClick={tell}
                  >
                    Send
                  </Button>
                  <Button kind="quiet" onClick={() => setWriting(false)}>
                    Back
                  </Button>
                </div>
              </Show>
            </Match>
          </Switch>
          <Show when={!props.question.service}>
            <button
              type="button"
              class="cv-link cv-let"
              disabled={locked()}
              title="Full autopilot: nothing in this build waits for you any more"
              onClick={() => done(props.answers.letGo(runId(), id()))}
            >
              Allow everything in this build
            </button>
          </Show>
        </div>
      }
    >
      {/* biome-ignore lint/a11y/useSemanticElements: card inside a build turn */}
      <div
        class="cv-ask wk-approval"
        role="group"
        tabIndex={-1}
        aria-label={approvalTitle(props.question.name)}
      >
        <div class="wk-approval-head">
          <span class="wk-approval-icon" aria-hidden="true">
            <Icon name="shield" size={15} />
          </span>
          <strong class="wk-approval-title">{approvalTitle(props.question.name)}</strong>
          <Show when={props.asker !== "This conversation"}>
            <span class="wk-approval-asker">{props.asker}</span>
          </Show>
        </div>
        <pre>{props.question.detail}</pre>
        <Show when={lines() > LONG}>
          <p class="cv-hint">{lines()} lines. Scroll to read all of them.</p>
        </Show>
        <Show when={props.answers.problem(id())}>{(text) => <p role="alert">{text()}</p>}</Show>
        <Show
          when={writing()}
          fallback={
            <div class="wk-approval-bar">
              <Button disabled={locked()} onClick={() => answer(false)}>
                Decline
              </Button>
              <Button kind="primary" disabled={locked()} onClick={() => answer(true)}>
                Approve
              </Button>
              <IconButton icon="more" size={15} label="More approval options" onClick={openMore} />
            </div>
          }
        >
          <textarea
            ref={box}
            rows={2}
            maxLength={MAX_SAID}
            aria-label="What it should do instead"
            placeholder="Decline and tell the agent what to do instead"
            value={said()}
            onInput={(e) => setSaid(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                tell();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setWriting(false);
              }
            }}
          />
          <div class="wk-approval-bar">
            <Button kind="quiet" onClick={() => setWriting(false)}>
              Back
            </Button>
            <Button
              kind="primary"
              disabled={props.answers.sending(id()) || !said().trim()}
              onClick={tell}
            >
              Decline and redirect
            </Button>
          </div>
        </Show>
      </div>
    </Show>
  );
}
