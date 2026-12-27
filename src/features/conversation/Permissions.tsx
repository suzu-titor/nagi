import { createMemo, For, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { AgentApproval } from "../../lib/contracts";
import { RequestCard, useAnswers } from "./RequestCard";
import { conversation, focusComposer, runs } from "./state";
import { wants } from "./words";

/**
 * Everything that waits for a yes or no, from this conversation and its
 * helpers. Stays above the message box so it cannot scroll out of sight.
 */
export function Permissions(props: { helpersOnly?: boolean } = {}) {
  let root: HTMLElement | undefined;
  const sources = () => [
    ...(props.helpersOnly ? [] : runs().map((run) => ({ run, helper: null as string | null }))),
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
  const answers = useAnswers(waiting);
  const asker = (q: AgentApproval) => from(q)?.helper ?? "This conversation";
  const newest = () => waiting().at(-1);
  /** The answered card is gone, so the keyboard goes to the next one or back to writing. */
  const goOn = () => {
    const at = document.activeElement;
    if (at && at !== document.body && !root?.contains(at)) return;
    const next = root?.querySelector<HTMLElement>(".cv-ask");
    if (next) next.focus();
    else focusComposer();
  };

  return (
    <>
      <p class="ui-hidden" role="alert">
        <Show when={newest()}>{(q) => `${asker(q())} ${wants(q().name)}`}</Show>
      </p>
      <Show when={waiting().length > 0}>
        <section ref={root} class="cv-asks" aria-label="Waiting for your permission">
          <For each={waiting()}>
            {(q) => (
              <RequestCard
                question={{
                  ...{ requestId: q.requestId, name: q.name, detail: q.detail },
                  runId: from(q)?.run.id ?? "",
                }}
                asker={asker(q)}
                project={workspace()?.name}
                place={from(q)?.run.build?.place}
                answers={answers}
                onAnswered={goOn}
              />
            )}
          </For>
        </section>
      </Show>
    </>
  );
}
