import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import type { AgentRun } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { Button } from "../../ui";
import { DiffView } from "../build/DiffView";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

/** Changes that wait for a decision. The project stays as it is until then. */
export function Proposal(props: {
  run: AgentRun;
  /** Names another conversation or helper that changes the same file. */
  nameOf: (runId: string) => string;
  onHandled: () => void;
  onPreview: (runId: string) => void;
}) {
  const [proposal, { refetch }] = createResource(
    () => props.run.id,
    (runId) => call("agent_proposal", { runId }),
  );
  const [skipped, setSkipped] = createSignal<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const all = () => proposal.latest?.files ?? [];
  const chosen = createMemo(
    () =>
      new Set(
        all()
          .map((f) => f.path)
          .filter((p) => !skipped().has(p)),
      ),
  );
  const choose = (path: string, include: boolean) => {
    const next = new Set(skipped());
    if (include) next.delete(path);
    else next.add(path);
    setSkipped(next);
  };
  const conflicts = () => all().filter((f) => f.fit === "conflict" && chosen().has(f.path));
  const edited = () => all().filter((f) => f.fit === "changed" && chosen().has(f.path));
  const shared = () => all().filter((f) => f.alsoIn.length > 0 && chosen().has(f.path));
  const list = (some: { path: string }[]) => some.map((f) => f.path).join(", ");

  const handle = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      props.onHandled();
    } catch (e) {
      setError(message(e));
      // The project moved on, so what fits has to be worked out again.
      void refetch();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section class="cv-proposal" aria-label="Proposed changes">
      <p>
        These changes are in a separate copy. Your project stays as it is until you add them.
        <Show when={chosen().size < all().length}> Files you leave out are discarded.</Show>
      </p>
      <Show when={proposal.error}>
        <p role="alert" class="cv-notice">
          {message(proposal.error)}
          <button type="button" class="cv-link" onClick={() => void refetch()}>
            Try again
          </button>
        </p>
      </Show>
      <Show when={conflicts().length > 0}>
        <p role="alert" class="cv-notice">
          You changed the same lines in {list(conflicts())} since this started, so those changes no
          longer fit. Leave them out, or ask for the change again.
        </p>
      </Show>
      <Show when={edited().length > 0}>
        <p class="cv-hint">
          You edited {list(edited())} since this started. The changes still fit and keep your edits.
        </p>
      </Show>
      <For each={shared()}>
        {(f) => (
          <p class="cv-hint">
            {f.path} is also changed by {f.alsoIn.map(props.nameOf).join(" and ")}. Adding one may
            stop the other from fitting.
          </p>
        )}
      </For>
      <Show when={!proposal.error && proposal.latest}>
        {(p) => <DiffView diff={p().diff} chosen={chosen()} onChoose={choose} />}
      </Show>
      <Show when={error()}>
        <p role="alert" class="cv-notice">
          {error()}
        </p>
      </Show>
      <div class="cv-actions" data-decide>
        <Button
          kind="primary"
          disabled={busy() || chosen().size === 0 || conflicts().length > 0}
          onClick={() =>
            void handle(() => call("agent_accept", { runId: props.run.id, paths: [...chosen()] }))
          }
        >
          Add {files(chosen().size)} to project
        </Button>
        <Button disabled={busy()} onClick={() => props.onPreview(props.run.id)}>
          Preview
        </Button>
        <Button
          kind="quiet"
          disabled={busy()}
          onClick={() => void handle(() => call("agent_reject", { runId: props.run.id }))}
        >
          Discard changes
        </Button>
      </div>
    </section>
  );
}
