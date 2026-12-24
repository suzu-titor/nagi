import { createMemo, createSignal, For, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { AgentApproval } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { Button } from "../../ui";
import { conversation, runs } from "./state";
import { wants } from "./words";

interface Asked {
  runId: string;
  /** Null for the conversation itself. */
  helper: string | null;
  question: AgentApproval;
}

/**
 * Everything that waits for a yes or no, from this conversation and its
 * helpers. Stays above the message box so it cannot scroll out of sight.
 */
export function Permissions() {
  const waiting = createMemo<Asked[]>(() => {
    const from = (list: ReturnType<typeof runs>, helper: string | null) =>
      list.flatMap((r) =>
        r.approvals
          .filter((q) => q.answer === null)
          .map((question) => ({ runId: r.id, helper, question })),
      );
    return [
      ...from(runs(), null),
      ...(conversation.open?.helpers ?? []).flatMap((h) => from(h.runs, h.thread.title)),
    ].sort((a, b) => a.question.askedAt - b.question.askedAt);
  });
  const [problem, setProblem] = createSignal<{ id: string; text: string } | null>(null);
  const [answering, setAnswering] = createSignal<ReadonlySet<string>>(new Set());

  const answer = async ({ runId, question }: Asked, allow: boolean) => {
    const id = question.requestId;
    if (answering().has(id)) return;
    setAnswering((now) => new Set(now).add(id));
    setProblem(null);
    try {
      await call("agent_respond", { runId, requestId: id, allow });
    } catch (e) {
      const text = e instanceof AppError ? e.message : "Try again.";
      setProblem({ id, text: `Your answer didn't arrive. ${text}` });
    } finally {
      setAnswering((now) => new Set([...now].filter((x) => x !== id)));
    }
  };

  return (
    <Show when={waiting().length > 0}>
      <section class="cv-asks" aria-label="Waiting for your permission">
        <For each={waiting()}>
          {(asked) => (
            <div
              class="cv-ask"
              role="alertdialog"
              aria-label={`${asked.helper ?? "This conversation"} needs permission`}
            >
              <p>
                <Show when={asked.helper} fallback={<strong>This conversation</strong>}>
                  {(name) => <strong>{name()}</strong>}
                </Show>{" "}
                {wants(asked.question.name)}
                <Show when={workspace()?.name}>{(name) => <> in its copy of {name()}</>}</Show>
              </p>
              <pre>{asked.question.detail}</pre>
              <Show when={problem()?.id === asked.question.requestId}>
                <p role="alert">{problem()?.text}</p>
              </Show>
              <div class="cv-actions">
                <Button
                  kind="primary"
                  disabled={answering().has(asked.question.requestId)}
                  onClick={() => void answer(asked, true)}
                >
                  Allow once
                </Button>
                <Button
                  disabled={answering().has(asked.question.requestId)}
                  onClick={() => void answer(asked, false)}
                >
                  Don't allow
                </Button>
              </div>
            </div>
          )}
        </For>
      </section>
    </Show>
  );
}
