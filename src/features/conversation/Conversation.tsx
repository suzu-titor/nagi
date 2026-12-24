import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { AgentRun, PageSource } from "../../lib/contracts";
import { Composer } from "./Composer";
import { HelperList } from "./Helpers";
import { Permissions } from "./Permissions";
import { RunView } from "./RunView";
import { conversation, draft, runById, runs, threadId } from "./state";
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

/** The open conversation. Every surface shows this one. */
export function Conversation(props: ConversationProps) {
  let scroller!: HTMLDivElement;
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
  // conversation or sending a message always goes to its end.
  let following = true;
  let shown = "";
  const toEnd = () => scroller.scrollTo({ top: scroller.scrollHeight });
  const lastPiece = createMemo(() => {
    const run = runs().at(-1);
    const item = run?.transcript.at(-1);
    const length = item?.kind === "text" ? item.text.length : 0;
    return `${threadId()}/${run?.id}/${run?.transcript.length}/${length}/${run?.state}`;
  });
  createEffect(() => {
    lastPiece();
    const now = `${threadId()}/${runs().at(-1)?.id}`;
    if (now !== shown) following = true;
    shown = now;
    if (following) requestAnimationFrame(toEnd);
    else setBehind(true);
  });
  // Opening a pane or a disclosure changes heights without any new output.
  const watcher = new ResizeObserver(() => following && toEnd());
  onCleanup(() => watcher.disconnect());

  const empty = () => runs().length === 0 && helpers().length === 0;
  return (
    <section
      class="cv"
      data-compact={props.compact ? "" : undefined}
      data-empty={empty() ? "" : undefined}
      aria-label="Conversation"
    >
      <div
        ref={(el) => {
          scroller = el;
          watcher.observe(el);
        }}
        class="cv-scroll"
        role="log"
        aria-label="Messages"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling area must be reachable by keyboard
        tabIndex={0}
        onScroll={() => {
          following = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_END;
          if (following) setBehind(false);
        }}
      >
        <div class="cv-column">
          <Show when={empty()}>
            <h2 class="cv-empty">
              {props.pageId
                ? "What do you want to know?"
                : draft().mode === "build"
                  ? "What should change?"
                  : "What are you working on?"}
            </h2>
          </Show>
          <For each={runs()}>
            {(run) => (
              <RunView
                run={run}
                helpers={helpersOf(run)}
                nameOf={nameOf}
                surface={props}
                last={runs().at(-1)?.id === run.id}
              />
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
        </div>
      </div>
      <div class="cv-foot">
        <Show when={behind()}>
          <button
            type="button"
            class="cv-behind"
            onClick={() => {
              following = true;
              setBehind(false);
              toEnd();
            }}
          >
            Newest
          </button>
        </Show>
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
