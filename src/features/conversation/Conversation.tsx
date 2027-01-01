import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
  untrack,
} from "solid-js";
import { session, workspace } from "../../lib/app-state";
import type { AskedChoices } from "../../lib/commands/build";
import type { Handoff } from "../../lib/commands/handoffs";
import type { AgentRun, PageSource } from "../../lib/contracts";
import { openFile } from "../build/editor-state";
import { showRunDiff } from "../build/review-state";
import { HandoffCard } from "../handoff/HandoffCard";
import { from as handedFrom } from "../handoff/state";
import { loadWritten } from "../handoff/written";
import { bindShortcuts } from "../shell/shortcuts";
import { openTool } from "../shell/view";
import { newBuild } from "../t3";
import { Activity } from "./Activity";
import { BuildStart } from "./BuildStart";
import { Composer } from "./Composer";
import { FindInThread } from "./FindInThread";
import { HelperList } from "./Helpers";
import { Permissions } from "./Permissions";
import { shell } from "./page";
import { QuestionDrawer } from "./QuestionDrawer";
import { Queue } from "./Queue";
import { RunView } from "./RunView";
import { useSeen } from "./seen";
import {
  answerChoices,
  conversation,
  draft,
  focusComposer,
  runById,
  runs,
  threadId,
} from "./state";
import { TurnMarks } from "./TurnMarks";
import { isActive } from "./turn";
import { STATE } from "./words";
import "./conversation.css";
import "./work.css";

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
  /** Explicit override for Build's conversation look. Defaults to `conversation.mode === "build"`. */
  build?: boolean;
}

const NEAR_END = 120;
const ABOVE_ANSWER = 16;
/** Above this many turns, Build mounts a sliding window so 300+ turns stay smooth. */
const WINDOW_THRESHOLD = 40;
const WINDOW_SIZE = 24;
const WINDOW_BUFFER = 6;
const DEFAULT_TURN_HEIGHT = 200;

/** Turns an absolute or Windows path inside the open project into a project-relative path. */
function relativeToProject(raw: string): string {
  const clean = raw.replaceAll("\\", "/");
  const root = workspace()?.path?.replaceAll("\\", "/").replace(/\/+$/, "");
  if (root && clean.toLowerCase().startsWith(`${root.toLowerCase()}/`)) {
    return clean.slice(root.length + 1);
  }
  return clean.replace(/^\.\//, "");
}

/** The open conversation of the place the person is in. */
export function Conversation(props: ConversationProps) {
  let root!: HTMLElement;
  let scroller!: HTMLElement;
  /** A conversation stays in the place it was drawn for. */
  const inBuild = untrack(() => session.layout) === "build";
  const [behind, setBehind] = createSignal(false);
  const [finding, setFinding] = createSignal(false);
  const [currentIndex, setCurrentIndex] = createSignal(0);

  // Only a part of a long conversation is drawn, and it moves along with the reading.
  const heights = new Map<string, number>();
  const [windowStart, setWindowStart] = createSignal(0);
  const windowed = () => runs().length > WINDOW_THRESHOLD;
  const startIdx = () =>
    windowed() ? Math.max(0, Math.min(windowStart(), runs().length - WINDOW_SIZE)) : 0;
  const endIdx = () =>
    windowed() ? Math.min(runs().length, startIdx() + WINDOW_SIZE) : runs().length;
  const visibleRuns = createMemo(() => runs().slice(startIdx(), endIdx()));

  const heightOf = (run: AgentRun) => heights.get(run.id) ?? DEFAULT_TURN_HEIGHT;
  const sumHeights = (from: number, to: number) => {
    const list = runs();
    let total = 0;
    for (let i = from; i < to; i += 1) {
      const r = list[i];
      if (r) total += heightOf(r);
    }
    return total;
  };
  const topPad = createMemo(() => (windowed() ? sumHeights(0, startIdx()) : 0));
  const bottomPad = createMemo(() => (windowed() ? sumHeights(endIdx(), runs().length) : 0));

  const measureVisible = () => {
    if (!scroller) return;
    for (const el of scroller.querySelectorAll<HTMLElement>(".cv-run[data-run-id]")) {
      const id = el.dataset.runId;
      if (id && el.offsetHeight > 0) heights.set(id, el.offsetHeight + (inBuild ? 32 : 40));
    }
  };

  // Reset window to the end when opening another conversation or when a new turn arrives while following.
  createEffect(
    on(
      () => [threadId(), runs().length] as const,
      ([, len]) => {
        if (len > WINDOW_THRESHOLD) {
          if (following || startIdx() + WINDOW_SIZE > len) {
            setWindowStart(Math.max(0, len - WINDOW_SIZE));
          }
          setCurrentIndex(Math.max(0, len - 1));
        } else {
          setWindowStart(0);
          setCurrentIndex(Math.max(0, len - 1));
        }
      },
    ),
  );
  createEffect(
    on(threadId, () => {
      heights.clear();
      setFinding(false);
    }),
  );

  // Ctrl+F opens Find in thread inside Build when no web page owns the shortcut.
  createEffect(() => {
    if (!inBuild || props.pageId) return;
    const stop = bindShortcuts({
      find: () => {
        if (!root?.isConnected || root.closest("[hidden]")) return false;
        setFinding(true);
        return true;
      },
    });
    onCleanup(stop);
  });

  const openBuildFile = (path: string, line: number | null) => {
    const rel = relativeToProject(path);
    openFile(rel, line);
    openTool("editor");
  };
  const openBuildDiff = (runId: string) => {
    showRunDiff(runId);
    openTool("changes");
  };

  const waitingChoices = createMemo<{ runId: string; asked: AskedChoices } | null>(() => {
    for (let i = runs().length - 1; i >= 0; i -= 1) {
      const r = runs()[i];
      if (r?.build?.choices) return { runId: r.id, asked: r.build.choices };
    }
    return null;
  });

  /** Words typed while one question waits are the answer to it. */
  const answerInWords = async (text: string) => {
    const waiting = waitingChoices();
    const [question, ...more] = waiting?.asked.questions ?? [];
    if (!waiting || !question || more.length > 0) return false;
    await answerChoices(waiting.runId, waiting.asked.requestId, { [question.id]: [text] });
    return true;
  };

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
    return [...(last?.querySelectorAll(":scope > .cv-reply .cv-text") ?? [])].at(-1) ?? null;
  };
  const toNewest = () => {
    if (!scroller) return;
    const end = scroller.scrollHeight - scroller.clientHeight;
    const from = answer()?.getBoundingClientRect().top;
    const start =
      from === undefined
        ? end
        : from - scroller.getBoundingClientRect().top + scroller.scrollTop - ABOVE_ANSWER;
    scroller.scrollTo({ top: Math.max(0, Math.min(start, end)) });
    placed = scroller.scrollTop;
  };

  const jumpToRun = (runId: string, index: number) => {
    following = false;
    setCurrentIndex(index);
    if (windowed()) {
      const targetStart = Math.max(
        0,
        Math.min(runs().length - WINDOW_SIZE, index - Math.floor(WINDOW_SIZE / 3)),
      );
      if (index < startIdx() + 2 || index >= endIdx() - 2) {
        setWindowStart(targetStart);
      }
    }
    requestAnimationFrame(() => {
      const el = scroller?.querySelector<HTMLElement>(`.cv-run[data-run-id="${runId}"]`);
      if (!el || !scroller) return;
      const top =
        el.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop -
        16;
      scroller.scrollTo({ top: Math.max(0, top) });
      placed = scroller.scrollTop;
    });
  };

  let scrollFrame = 0;
  const syncWindowOnScroll = () => {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      if (!scroller) return;
      measureVisible();
      const list = runs();
      if (list.length === 0) return;
      const y = scroller.scrollTop + scroller.clientHeight * 0.35;
      let acc = 0;
      let at = list.length - 1;
      for (let i = 0; i < list.length; i += 1) {
        acc += heightOf(list[i] as AgentRun);
        if (acc >= y) {
          at = i;
          break;
        }
      }
      setCurrentIndex(at);
      if (!windowed()) return;
      if (at < startIdx() + WINDOW_BUFFER && startIdx() > 0) {
        setWindowStart(Math.max(0, at - Math.floor(WINDOW_SIZE / 2)));
      } else if (at > endIdx() - WINDOW_BUFFER && endIdx() < list.length) {
        setWindowStart(Math.min(list.length - WINDOW_SIZE, at - Math.floor(WINDOW_SIZE / 2)));
      }
    });
  };
  onCleanup(() => scrollFrame && cancelAnimationFrame(scrollFrame));

  /** What was started from here, each after the message it came after. */
  const handed = createMemo(() => handedFrom(conversation.open?.thread.id));
  // What they wrote is part of this conversation from then on.
  createEffect(() => {
    for (const h of handed()) {
      if (h.state !== "done" || !h.detail.noteId) continue;
      untrack(() => void loadWritten(h).catch(() => {}));
    }
  });
  const handedAfter = (at: number): Handoff[] => {
    const since = at < 0 ? 0 : (runs()[at]?.queuedAt ?? 0);
    const until = runs()[at + 1]?.queuedAt ?? Number.POSITIVE_INFINITY;
    return handed().filter((h) => h.createdAt >= since && h.createdAt < until);
  };
  const lastPiece = createMemo(() => {
    const run = runs().at(-1);
    const item = run?.transcript.at(-1);
    const length =
      item?.kind === "text"
        ? item.text.length
        : item?.kind === "step"
          ? (item.output?.length ?? 0)
          : 0;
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
      ref={root}
      class="cv"
      data-build={inBuild ? "" : undefined}
      data-compact={props.compact ? "" : undefined}
      data-empty={empty() ? "" : undefined}
      aria-label="Conversation"
      onKeyDown={(e) => {
        if (inBuild && (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
          e.preventDefault();
          e.stopPropagation();
          setFinding(true);
        }
      }}
    >
      <Show when={inBuild && finding()}>
        <FindInThread
          runs={runs}
          scroller={() => scroller}
          onJump={jumpToRun}
          onClose={() => {
            setFinding(false);
            focusComposer();
          }}
        />
      </Show>
      <Show when={inBuild && runs().length >= 2}>
        <TurnMarks runs={runs} currentIndex={currentIndex} onJump={jumpToRun} />
      </Show>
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
          if (inBuild || windowed()) syncWindowOnScroll();
        }}
      >
        <div class="cv-column" ref={(el) => watcher.observe(el)}>
          <Show when={empty()}>
            <Show when={!inBuild} fallback={<BuildStart />}>
              <h2 class="cv-empty">
                {draft().mode === "build"
                  ? newBuild()
                    ? "What do you want to build?"
                    : "What should change?"
                  : props.pageId
                    ? "What do you want to know?"
                    : "What are you working on?"}
              </h2>
            </Show>
          </Show>
          <Show when={startIdx() === 0 && conversation.open?.broughtFrom}>
            {(from) => (
              <p class="cv-copied">
                Brought over from {from()}. The messages came along, not the commands and changes
                between them.
              </p>
            )}
          </Show>
          <Show when={startIdx() === 0 && !lastCopied()}>
            <CopiedFrom />
          </Show>
          <Show when={startIdx() === 0}>
            <For each={handedAfter(-1)}>
              {(h) => <HandoffCard item={h} onOpenUrl={props.onOpenUrl} />}
            </For>
          </Show>
          <Show when={topPad() > 0}>
            <div class="wk-spacer" style={{ height: `${topPad()}px` }} aria-hidden="true" />
          </Show>
          <For each={visibleRuns()}>
            {(run, localAt) => {
              const at = () => startIdx() + localAt();
              return (
                <>
                  <RunView
                    run={run}
                    helpers={helpersOf(run)}
                    nameOf={nameOf}
                    surface={props}
                    last={runs().at(-1)?.id === run.id}
                    before={runs()[at() - 1]}
                    next={runs()[at() + 1]}
                    build={inBuild}
                    onOpenFile={inBuild ? openBuildFile : undefined}
                    onOpenDiff={inBuild ? openBuildDiff : undefined}
                  />
                  <Show when={lastCopied() === run.id}>
                    <CopiedFrom />
                  </Show>
                  <For each={handedAfter(at())}>
                    {(h) => <HandoffCard item={h} onOpenUrl={props.onOpenUrl} />}
                  </For>
                </>
              );
            }}
          </For>
          <Show when={bottomPad() > 0}>
            <div class="wk-spacer" style={{ height: `${bottomPad()}px` }} aria-hidden="true" />
          </Show>
          <Show when={byHand().length > 0}>
            <HelperList
              title="Helpers you started"
              helpers={byHand()}
              nameOf={nameOf}
              surface={props}
              build={inBuild}
              onOpenFile={inBuild ? openBuildFile : undefined}
              onOpenDiff={inBuild ? openBuildDiff : undefined}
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
              if (windowed()) setWindowStart(Math.max(0, runs().length - WINDOW_SIZE));
              requestAnimationFrame(toNewest);
            }}
          >
            Newest
          </button>
        </Show>
      </div>
      <div class="cv-foot">
        <Activity />
        <Permissions helpersOnly={inBuild} />
        <Composer
          drawer={
            <Show when={waitingChoices()}>
              {(w) => <QuestionDrawer runId={w().runId} asked={w().asked} />}
            </Show>
          }
          hasQuestion={waitingChoices() !== null}
          takesWords={answerInWords}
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
