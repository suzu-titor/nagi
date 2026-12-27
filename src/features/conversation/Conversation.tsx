import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { session } from "../../lib/app-state";
import type { Handoff } from "../../lib/commands/handoffs";
import type { AgentRun, PageSource } from "../../lib/contracts";
import { HandoffCard } from "../handoff/HandoffCard";
import { from as handedFrom } from "../handoff/state";
import { Activity } from "./Activity";
import { BuildStart } from "./BuildStart";
import { Composer } from "./Composer";
import { HelperList } from "./Helpers";
import { Permissions } from "./Permissions";
import { shell } from "./page";
import { Queue } from "./Queue";
import { RunView } from "./RunView";
import { useSeen } from "./seen";
import { conversation, draft, runById, runs, threadId } from "./state";
import { isActive } from "./turn";
import { STATE } from "./words";
import "./conversation.css";

export interface ConversationProps {
  /** Beside a page. Otherwise it has the width of the window. */
  compact: boolean;
  /** The page beside the conversation, if there is one. */
  pageId: string | null;
  onOpenUrl: (url: string) => void;
  /** Opens the question about trusting the project. */
  onTrust: () => void;
  /** Lets the person choose where in the notebook a reply goes. */
  onSaveToNotebook: (request: {
    title: string;
    body: string;
    sources: PageSource[];
  }) => Promise<boolean>;
  /** Continues in Build. The message is already prepared and nothing runs. */
  onBuild: () => void;
  /** Shows a run's proposed files as a page. */
  onPreview: (runId: string) => void;
  /** The project's files changed because proposed changes were added. */
  onProjectChanged?: () => void;
}

const NEAR_END = 120;
const ABOVE_ANSWER = 16;

/** The open conversation of the place the person is in. */
export function Conversation(props: ConversationProps) {
  let scroller!: HTMLElement;
  /** A conversation stays in the place it was drawn for. */
  const inBuild = untrack(() => session.layout) === "build";
  const [behind, setBehind] = createSignal(false);
  const helpers = () => conversation.open?.helpers ?? [];
  const byHand = () => helpers().filter((h) => h.thread.parentRunId === null);
  const helpersOf = (run: AgentRun) => helpers().filter((h) => h.thread.parentRunId === run.id);
  const nameOf = (id: string) => {
    const helper = helpers().find((h) => h.runs.some((r) => r.id === id));
    if (helper) return `the helper "${helper.thread.title}"`;
    return runById(id) ? "an earlier message here" : "another conversation";
  };

  // Follow new output unless the person has scrolled up to read. Opening a
  // conversation or sending a message always goes to what is newest.
  let following = true;
  let shown = "";
  let placed = -1;
  /** A finished build has its changes below its answer, and the answer comes first. */
  const answer = () => {
    const run = runs().at(-1);
    if (run?.mode !== "build" || run.state !== "done") return null;
    const last = [...scroller.querySelectorAll(".cv-run")].at(-1);
    return [...(last?.querySelectorAll(":scope > .cv-reply > .cv-text") ?? [])].at(-1) ?? null;
  };
  const toNewest = () => {
    const end = scroller.scrollHeight - scroller.clientHeight;
    const from = answer()?.getBoundingClientRect().top;
    const start =
      from === undefined
        ? end
        : from - scroller.getBoundingClientRect().top + scroller.scrollTop - ABOVE_ANSWER;
    scroller.scrollTo({ top: Math.max(0, Math.min(start, end)) });
    placed = scroller.scrollTop;
  };
  /** What was started from here, each after the message it came after. */
  const handed = createMemo(() => handedFrom(conversation.open?.thread.id));
  const handedAfter = (at: number): Handoff[] => {
    const since = at < 0 ? 0 : (runs()[at]?.queuedAt ?? 0);
    const until = runs()[at + 1]?.queuedAt ?? Number.POSITIVE_INFINITY;
    return handed().filter((h) => h.createdAt >= since && h.createdAt < until);
  };
  const lastPiece = createMemo(() => {
    const run = runs().at(-1);
    const item = run?.transcript.at(-1);
    const length = item?.kind === "text" ? item.text.length : 0;
    return `${threadId()}/${handed().length}/${run?.id}/${run?.transcript.length}/${length}/${run?.state}`;
  });
  createEffect(() => {
    lastPiece();
    const now = `${threadId()}/${handed().length}/${runs().at(-1)?.id}`;
    if (now !== shown) following = true;
    shown = now;
    if (following) requestAnimationFrame(toNewest);
    else setBehind(true);
  });
  // Changes and helpers arrive after the text, and panes change the width. What
  // the person opened themselves stays where they are looking.
  let touched = 0;
  const touch = () => {
    touched = performance.now();
  };
  const watcher = new ResizeObserver(() => {
    if (following && performance.now() - touched > 600) toNewest();
  });
  onCleanup(() => watcher.disconnect());
  useSeen(() => scroller);
  /** Read out once, when a reply ends. */
  const [ended, setEnded] = createSignal("");
  let working: string | null = null;
  createEffect(() => {
    const run = runs().at(-1);
    if (run && isActive(run.state)) {
      working = run.id;
      setEnded("");
    } else if (run && run.id === working) {
      working = null;
      setEnded(run.state === "done" ? "Reply finished" : STATE[run.state]);
    }
  });

  /** Where the copied messages end and the person's own begin. */
  const lastCopied = createMemo(() => {
    const open = conversation.open;
    if (!open?.copiedFrom) return undefined;
    return runs().findLast((run) => run.queuedAt <= open.thread.createdAt)?.id;
  });
  const empty = () => runs().length === 0 && helpers().length === 0 && handed().length === 0;
  return (
    <section
      class="cv"
      data-build={inBuild ? "" : undefined}
      data-compact={props.compact ? "" : undefined}
      data-empty={empty() ? "" : undefined}
      aria-label="Conversation"
    >
      <section
        ref={(el: HTMLElement) => {
          scroller = el;
          watcher.observe(el);
        }}
        class="cv-scroll"
        aria-label="Messages"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling area must be reachable by keyboard
        tabIndex={0}
        onPointerDown={touch}
        onKeyDown={touch}
        onScroll={() => {
          const left = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
          following = Math.abs(scroller.scrollTop - placed) < 2 || (!answer() && left < NEAR_END);
          if (following || left < NEAR_END) setBehind(false);
        }}
      >
        <div class="cv-column" ref={(el) => watcher.observe(el)}>
          <Show when={empty()}>
            <Show when={!inBuild} fallback={<BuildStart />}>
              <h2 class="cv-empty">
                {draft().mode === "build"
                  ? "What should change?"
                  : props.pageId
                    ? "What do you want to know?"
                    : "What are you working on?"}
              </h2>
            </Show>
          </Show>
          <Show when={conversation.open?.broughtFrom}>
            {(from) => (
              <p class="cv-copied">
                Brought over from {from()}. The messages came along, not the commands and changes
                between them.
              </p>
            )}
          </Show>
          <Show when={!lastCopied()}>
            <CopiedFrom />
          </Show>
          <For each={handedAfter(-1)}>{(h) => <HandoffCard item={h} />}</For>
          <For each={runs()}>
            {(run, at) => (
              <>
                <RunView
                  run={run}
                  helpers={helpersOf(run)}
                  nameOf={nameOf}
                  surface={props}
                  last={runs().at(-1)?.id === run.id}
                />
                <Show when={lastCopied() === run.id}>
                  <CopiedFrom />
                </Show>
                <For each={handedAfter(at())}>{(h) => <HandoffCard item={h} />}</For>
              </>
            )}
          </For>
          <Show when={byHand().length > 0}>
            <HelperList
              title="Helpers you started"
              helpers={byHand()}
              nameOf={nameOf}
              surface={props}
            />
          </Show>
          <Show when={inBuild}>
            <Queue />
          </Show>
        </div>
      </section>
      <p class="ui-hidden" role="status">
        {ended()}
      </p>
      <div class="cv-return">
        <Show when={behind()}>
          <button
            type="button"
            class="cv-behind"
            onClick={() => {
              following = true;
              setBehind(false);
              toNewest();
            }}
          >
            Newest
          </button>
        </Show>
      </div>
      <div class="cv-foot">
        <Activity />
        <Permissions />
        <Composer
          compact={props.compact}
          pageId={props.pageId}
          onOpenUrl={props.onOpenUrl}
          onTrust={props.onTrust}
        />
      </div>
    </section>
  );
}

/** Says that the messages above came from another conversation, and leads back to it. */
function CopiedFrom() {
  return (
    <Show when={conversation.open?.copiedFrom}>
      {(from) => (
        <p class="cv-copied">
          Copied from{" "}
          <button
            type="button"
            class="cv-link"
            onClick={() => shell().openConversation({ ...from(), id: from().threadId })}
          >
            {from().title}
          </button>
        </p>
      )}
    </Show>
  );
}
