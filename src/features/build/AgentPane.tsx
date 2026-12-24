import {
  type Component,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
  on as track,
} from "solid-js";
import { produce, unwrap } from "solid-js/store";
import { saveSession, session, setSession, workspace } from "../../lib/app-state";
import type { AgentProvider, AgentRun, ContextAttachment } from "../../lib/contracts";
import { AppError, call, on } from "../../lib/ipc";
import { agent, answered, isActive, receive, showRuns } from "./agent-state";
import { DiffView } from "./DiffView";
import { refreshOpenFiles } from "./editor-state";
import { NeedsTrust } from "./NeedsTrust";
import { projectChanged } from "./review-state";

const STATE = {
  running: "Working",
  waiting: "Waiting for you",
  done: "Finished",
  failed: "Stopped with a problem",
  cancelled: "Stopped",
} as const;

const REVIEW = {
  accepted: "Changes added to your project.",
  rejected: "Changes discarded.",
  none: "No files were changed.",
} as const;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Proposal(props: { run: AgentRun; onHandled: () => void }) {
  const [proposal, { refetch }] = createResource(
    () => props.run.id,
    (runId) => call("agent_proposal", { runId }),
  );
  const [skipped, setSkipped] = createSignal<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const chosen = createMemo(
    () =>
      new Set((proposal.latest?.files ?? []).map((f) => f.path).filter((p) => !skipped().has(p))),
  );
  const choose = (path: string, include: boolean) => {
    const next = new Set(skipped());
    if (include) next.delete(path);
    else next.add(path);
    setSkipped(next);
  };
  const handle = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      props.onHandled();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const total = () => proposal.latest?.files.length ?? 0;

  return (
    <section class="build-proposal" aria-label="Proposed changes">
      <p>
        These changes are in a separate copy. Your project stays as it is until you add them.
        <Show when={chosen().size < total()}> Files you leave out are discarded.</Show>
      </p>
      <Show when={proposal.error}>
        <p role="alert" class="build-notice">
          {message(proposal.error)}{" "}
          <button type="button" class="build-link" onClick={() => void refetch()}>
            Try again
          </button>
        </p>
      </Show>
      <Show when={!proposal.error && proposal.latest}>
        {(p) => <DiffView diff={p().diff} chosen={chosen()} onChoose={choose} />}
      </Show>
      <Show when={error()}>
        <p role="alert" class="build-notice">
          {error()}
        </p>
      </Show>
      <div class="build-actions">
        <button
          type="button"
          class="build-primary"
          disabled={busy() || chosen().size === 0}
          onClick={() =>
            void handle(() => call("agent_accept", { runId: props.run.id, paths: [...chosen()] }))
          }
        >
          Add {chosen().size} {chosen().size === 1 ? "file" : "files"} to project
        </button>
        <button
          type="button"
          class="build-secondary"
          disabled={busy()}
          onClick={() => void handle(() => call("agent_reject", { runId: props.run.id }))}
        >
          Discard changes
        </button>
      </div>
    </section>
  );
}

function Run(props: { run: AgentRun; onHandled: () => void }) {
  const questions = () => agent.questions[props.run.id] ?? [];
  const answer = async (requestId: string, allow: boolean) => {
    // An expired question is already refused, so it can leave the screen too.
    await call("agent_respond", { runId: props.run.id, requestId, allow }).catch(() => {});
    answered(props.run.id, requestId);
  };
  return (
    <article class="build-run">
      <details class="build-sent">
        <summary>{props.run.prompt.trim().split("\n")[0]}</summary>
        <pre>{props.run.prompt}</pre>
      </details>
      <For each={props.run.transcript}>
        {(item) =>
          item.kind === "text" ? (
            <p class="build-said">{item.text}</p>
          ) : (
            <p class="build-tool" title={item.detail}>
              <strong>{item.name}</strong> <code>{item.detail}</code>
            </p>
          )
        }
      </For>
      <For each={questions()}>
        {(q) => (
          <div class="build-question" role="alertdialog" aria-label="The agent needs permission">
            <p>
              The agent wants to use <strong>{q.name}</strong>:
            </p>
            <pre>{q.detail}</pre>
            <div class="build-actions">
              <button
                type="button"
                class="build-primary"
                onClick={() => void answer(q.requestId, true)}
              >
                Allow once
              </button>
              <button
                type="button"
                class="build-secondary"
                onClick={() => void answer(q.requestId, false)}
              >
                Don't allow
              </button>
            </div>
          </div>
        )}
      </For>
      <p class="build-state" role="status" data-active={isActive(props.run.state)}>
        {STATE[props.run.state]}
        <Show when={props.run.message}>. {props.run.message}</Show>
      </p>
      <Show when={!isActive(props.run.state)}>
        <Show
          when={props.run.review === "open"}
          fallback={<p class="build-state">{REVIEW[props.run.review as keyof typeof REVIEW]}</p>}
        >
          <Proposal run={props.run} onHandled={props.onHandled} />
        </Show>
      </Show>
    </article>
  );
}

export interface AgentPaneProps {
  /** Shows, adds and removes attachments, and previews the exact text sent. */
  tray: Component<{
    text: string;
    attachments: ContextAttachment[];
    onChange: (attachments: ContextAttachment[]) => void;
  }>;
  buildPrompt: (text: string, attachments: ContextAttachment[]) => string;
}

export function AgentPane(props: AgentPaneProps) {
  const [providers, { refetch }] = createResource(() => call("agent_providers"));
  const [provider, setProvider] = createSignal<AgentProvider["id"] | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [sending, setSending] = createSignal(false);
  let scroller!: HTMLDivElement;

  const load = async () => {
    const id = workspace()?.id;
    if (!id) return;
    const runs = await call("agent_runs", { workspaceId: id });
    if (workspace()?.id === id) showRuns(runs);
  };
  const reload = () => void load().catch((e) => setError(message(e)));

  let stop = () => {};
  let gone = false;
  onMount(async () => {
    const off = await on("agent:event", (e) => {
      const known = agent.runs.some((r) => r.id === e.runId);
      if (known) receive(e);
      // The saved run knows whether there is anything to review.
      if (e.kind === "state" && !isActive(e.state)) reload();
    });
    if (gone) off();
    else stop = off;
  });
  onCleanup(() => {
    gone = true;
    stop();
  });
  createEffect(
    track(
      () => workspace()?.id,
      () => {
        showRuns([]);
        reload();
      },
    ),
  );
  // Follow new output unless the person has scrolled up to read.
  createEffect(() => {
    const last = agent.runs.at(-1);
    const item = last?.transcript.at(-1);
    void (item?.kind === "text" ? item.text.length : last?.transcript.length);
    void last?.state;
    if (!scroller) return;
    const near = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
    if (near) requestAnimationFrame(() => scroller.scrollTo({ top: scroller.scrollHeight }));
  });

  const usable = () => (providers.latest ?? []).filter((p) => p.available);
  const selected = () => usable().find((p) => p.id === provider()) ?? usable()[0];
  const active = () => agent.runs.find((r) => isActive(r.state));

  const setText = (text: string) => {
    setSession("composer", "text", text);
    saveSession();
  };
  const setAttachments = (attachments: ContextAttachment[]) => {
    setSession(
      produce((s) => {
        s.composer.attachments = attachments;
      }),
    );
    saveSession();
  };

  const send = async () => {
    const id = workspace()?.id;
    const using = selected();
    const text = session.composer.text;
    if (!id || !using || !text.trim() || active() || sending()) return;
    setSending(true);
    setError(null);
    try {
      const prompt = props.buildPrompt(text, unwrap(session.composer.attachments));
      await call("agent_start", { workspaceId: id, provider: using.id, prompt });
      if (workspace()?.id !== id) return;
      setText("");
      setAttachments([]);
      await load();
    } catch (e) {
      // What was typed stays in the box, so nothing needs to be written again.
      setError(e instanceof AppError ? e.message : message(e));
    } finally {
      setSending(false);
    }
  };
  const handled = () => {
    reload();
    projectChanged();
    void refreshOpenFiles();
  };

  return (
    <section class="build-fill" aria-label="Agent">
      <Show
        when={workspace()?.trusted}
        fallback={
          <NeedsTrust reason="An agent reads this project, edits a separate copy, and may ask to run commands." />
        }
      >
        <div ref={scroller} class="build-scroll" role="log" aria-label="Conversation">
          <Show when={agent.runs.length === 0}>
            <div class="build-empty">
              <h2>Ask for a change</h2>
              <p>The agent works in a separate copy of the project. You decide what to keep.</p>
            </div>
          </Show>
          <For each={agent.runs}>{(run) => <Run run={run} onHandled={handled} />}</For>
        </div>
        <div class="build-composer">
          <Show when={!providers.loading && usable().length === 0}>
            <div class="build-notice" role="status">
              <span>
                No agent is ready. {(providers.latest ?? []).map((p) => p.reason).join(" ")} You can
                still write notes, edit files and review changes.
              </span>
              <button type="button" class="build-link" onClick={() => void refetch()}>
                Check again
              </button>
            </div>
          </Show>
          <Show when={error()}>
            <p role="alert" class="build-notice">
              {error()}
            </p>
          </Show>
          <props.tray
            text={session.composer.text}
            attachments={session.composer.attachments}
            onChange={setAttachments}
          />
          <textarea
            aria-label="What should change?"
            placeholder="What should change?"
            rows={3}
            value={session.composer.text}
            onInput={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div class="build-actions">
            <select
              aria-label="Agent"
              value={selected()?.id ?? ""}
              disabled={usable().length === 0}
              onChange={(e) => setProvider(e.currentTarget.value as AgentProvider["id"])}
            >
              <For each={usable()}>{(p) => <option value={p.id}>{p.name}</option>}</For>
            </select>
            <Show
              when={active()}
              fallback={
                <button
                  type="button"
                  class="build-primary"
                  disabled={!selected() || !session.composer.text.trim() || sending()}
                  onClick={() => void send()}
                >
                  Send
                </button>
              }
            >
              {(run) => (
                <button
                  type="button"
                  class="build-secondary"
                  onClick={() => void call("agent_cancel", { runId: run().id })}
                >
                  Stop
                </button>
              )}
            </Show>
          </div>
        </div>
      </Show>
    </section>
  );
}
