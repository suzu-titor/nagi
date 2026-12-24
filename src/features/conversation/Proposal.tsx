import { createMemo, createResource, createSignal, Show } from "solid-js";
import type { AgentRun } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { Button } from "../../ui";
import { DiffView } from "../build/DiffView";
import { files } from "./words";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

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
  // Reading a failed resource throws, which would hide the message below.
  const shown = () => (proposal.error ? undefined : proposal.latest);
  const all = () => shown()?.files ?? [];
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
  const fileOf = (path: string) => all().find((f) => f.path === path);
  const conflicts = () => all().filter((f) => f.fit === "conflict" && chosen().has(f.path));
  /** What a person should know before adding a file. */
  const note = (path: string): string | null => {
    const f = fileOf(path);
    if (!f) return null;
    if (f.fit === "conflict") {
      return "You changed the same lines since this started. Leave this file out, or ask for the change again.";
    }
    const parts = [
      f.fit === "changed" &&
        "You edited this file since. The change still fits and keeps your edits.",
      f.alsoIn.length > 0 &&
        `Also changed by ${f.alsoIn.map(props.nameOf).join(" and ")}. Adding one may stop the other from fitting.`,
    ].filter(Boolean);
    return parts.length ? parts.join(" ") : null;
  };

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
      <h3>{all().length > 0 ? `${files(all().length)} changed` : "Changes"}</h3>
      <Show when={proposal.error}>
        <p role="alert" class="cv-notice">
          {message(proposal.error)}
          <button type="button" class="cv-link" onClick={() => void refetch()}>
            Try again
          </button>
        </p>
      </Show>
      <Show when={shown()}>
        {(p) => <DiffView diff={p().diff} chosen={chosen()} onChoose={choose} note={note} closed />}
      </Show>
      <p class="cv-hint">
        Your project stays as it is until you add these.
        <Show when={chosen().size < all().length}> Files you leave out are discarded.</Show>
        <Show when={conflicts().length > 0}> Files that no longer fit must be left out.</Show>
      </p>
      <Show when={error()}>
        <p role="alert" class="cv-notice">
          {error()}
        </p>
      </Show>
      <div class="cv-actions" data-decide>
        <Button
          kind="primary"
          disabled={busy() || !shown() || chosen().size === 0 || conflicts().length > 0}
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
