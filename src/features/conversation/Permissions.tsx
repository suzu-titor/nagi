import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { AgentApproval } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { Button } from "../../ui";
import { conversation, focusComposer, runs, setAnswer } from "./state";
import { wants } from "./words";

/** A request that has just moved under the pointer cannot be answered at once. */
const SETTLE = 500;
/** More lines than this do not fit on the card at once. */
const LONG = 9;

/**
 * Everything that waits for a yes or no, from this conversation and its
 * helpers. Stays above the message box so it cannot scroll out of sight.
 */
export function Permissions() {
  let root: HTMLElement | undefined;
  const sources = () => [
    ...runs().map((run) => ({ run, helper: null as string | null })),
    ...(conversation.open?.helpers ?? []).flatMap((h) =>
      h.runs.map((run) => ({ run, helper: h.thread.title as string | null })),
    ),
  ];
  // The requests themselves, so a card stays the same card while others come and go.
  const waiting = createMemo(() =>
    sources()
      .flatMap(({ run }) => run.approvals.filter((q) => q.answer === null))
      .sort((a, b) => a.askedAt - b.askedAt),
  );
  const from = (question: AgentApproval) =>
    sources().find(({ run }) => run.approvals.some((q) => q.requestId === question.requestId));

  const [settled, setSettled] = createSignal(false);
  createEffect(
    on(
      () =>
        waiting()
          .map((q) => q.requestId)
          .join(),
      () => {
        setSettled(false);
        const wait = setTimeout(() => setSettled(true), SETTLE);
        onCleanup(() => clearTimeout(wait));
      },
    ),
  );

  const [problem, setProblem] = createSignal<{ id: string; text: string } | null>(null);
  const [answering, setAnswering] = createSignal<ReadonlySet<string>>(new Set());
  const locked = (q: AgentApproval) => !settled() || answering().has(q.requestId);

  const answer = async (question: AgentApproval, allow: boolean) => {
    const id = question.requestId;
    const runId = from(question)?.run.id;
    if (!runId || locked(question)) return;
    const hadFocus = root?.contains(document.activeElement);
    setAnswering((now) => new Set(now).add(id));
    setProblem(null);
    try {
      await call("agent_respond", { runId, requestId: id, allow });
      setAnswer(runId, id, allow ? "allowed" : "refused");
      if (hadFocus) {
        // The answered card is gone, so the keyboard goes to the next one or back to writing.
        const next = root?.querySelector<HTMLElement>(".cv-ask");
        if (next) next.focus();
        else focusComposer();
      }
    } catch (e) {
      const text = e instanceof AppError ? e.message : "Try again.";
      setProblem({ id, text: `Your answer didn't arrive. ${text}` });
    } finally {
      setAnswering((now) => new Set([...now].filter((x) => x !== id)));
    }
  };
  const asker = (q: AgentApproval) => from(q)?.helper ?? "This conversation";
  const newest = () => waiting().at(-1);

  return (
    <>
      <p class="ui-hidden" role="alert">
        <Show when={newest()}>{(q) => `${asker(q())} ${wants(q().name)}`}</Show>
      </p>
      <Show when={waiting().length > 0}>
        <section ref={root} class="cv-asks" aria-label="Waiting for your permission">
          <For each={waiting()}>
            {(q) => (
              // biome-ignore lint/a11y/useSemanticElements: a fieldset would need a legend in the box
              <div class="cv-ask" role="group" tabIndex={-1} aria-label={`${asker(q)} asks`}>
                <p>
                  <strong>{asker(q)}</strong> {wants(q.name)}
                  <Show when={workspace()?.name}>{(name) => <> in its copy of {name()}</>}</Show>
                </p>
                <pre>{q.detail}</pre>
                <Show when={q.detail.split("\n").length > LONG}>
                  <p class="cv-hint">
                    {q.detail.split("\n").length} lines. Scroll to read all of them.
                  </p>
                </Show>
                <Show when={problem()?.id === q.requestId}>
                  <p role="alert">{problem()?.text}</p>
                </Show>
                <div class="cv-actions">
                  <Button kind="primary" disabled={locked(q)} onClick={() => void answer(q, true)}>
                    Allow once
                  </Button>
                  <Button disabled={locked(q)} onClick={() => void answer(q, false)}>
                    Don't allow
                  </Button>
                </div>
              </div>
            )}
          </For>
        </section>
      </Show>
    </>
  );
}
