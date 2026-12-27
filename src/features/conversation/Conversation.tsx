import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { AskedChoices, MessageQueue } from "../../lib/commands/build";
import type { Handoff } from "../../lib/commands/handoffs";
import type { AgentRun, PageSource } from "../../lib/contracts";
import { call, on as listen } from "../../lib/ipc";
import { Button, showToast } from "../../ui";
import { openFile } from "../build/editor-state";
import { showRunDiff } from "../build/review-state";
import { HandoffCard } from "../handoff/HandoffCard";
import { from as handedFrom } from "../handoff/state";
import { bindShortcuts } from "../shell/shortcuts";
import { openTool } from "../shell/view";
import { Activity } from "./Activity";
import { Composer } from "./Composer";
import { FindInThread } from "./FindInThread";
import { HelperList } from "./Helpers";
import { Permissions } from "./Permissions";
import { shell } from "./page";
import { QuestionDrawer } from "./QuestionDrawer";
import { RunView } from "./RunView";
import { useSeen } from "./seen";
import { conversation, draft, focusComposer, runById, runs, threadId } from "./state";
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
  const isBuild = () => props.build ?? conversation.mode === "build";
  const [behind, setBehind] = createSignal(false);
  const [finding, setFinding] = createSignal(false);
  const [currentIndex, setCurrentIndex] = createSignal(0);

  // Sliding window for long Build conversations (300+ turns / 5,000+ steps).
  const heights = new Map<string, number>();
  const [windowStart, setWindowStart] = createSignal(0);
  const windowed = () => isBuild() && runs().length > WINDOW_THRESHOLD;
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
      if (id && el.offsetHeight > 0) heights.set(id, el.offsetHeight + 32);
    }
  };

  // Reset window to the end when opening another conversation or when a new turn arrives while following.
  createEffect(
    on(
      () => [threadId(), runs().length] as const,
      ([, len]) => {
        if (len > WINDOW_THRESHOLD && isBuild()) {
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

  // Queued messages waiting at the end of the thread (P2's Queue.tsx can replace this slot).
  const [queue, setQueue] = createSignal<MessageQueue>({ held: false, messages: [] });
  const loadQueue = (id: string | null) => {
    if (!id || !isBuild()) {
      setQueue({ held: false, messages: [] });
      return;
    }
    void call("queue_list", { threadId: id })
      .then((res) => {
        if (threadId() === id && res) setQueue(res);
      })
      .catch(() => {
        if (threadId() === id) setQueue({ held: false, messages: [] });
      });
  };
  createEffect(() => loadQueue(threadId()));
  createEffect(() => {
    if (!isBuild()) return;
    let alive = true;
    let stop: (() => void) | undefined;
    void listen("queue:changed", (e) => {
      if (alive && e.threadId === threadId()) loadQueue(e.threadId);
    }).then((unsub) => {
      if (alive) stop = unsub;
      else unsub();
    });
    onCleanup(() => {
      alive = false;
      stop?.();
    });
  });

  // Ctrl+F opens Find in thread inside Build when no web page owns the shortcut.
  createEffect(() => {
    if (!isBuild() || props.pageId) return;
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

  const sendQueuedNow = async (id: string) => {
    try {
      setQueue(await call("queue_send_now", { id }));
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Couldn't send that message now.", {
        error: true,
      });
    }
  };
  const removeQueued = async (id: string) => {
    try {
      setQueue(await call("queue_remove", { id }));
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Couldn't remove that message.", { error: true });
    }
  };

  return (
    <section
      ref={root}
      class="cv"
      data-build={isBuild() ? "" : undefined}
      data-compact={props.compact ? "" : undefined}
      data-empty={empty() ? "" : undefined}
      aria-label="Conversation"
      onKeyDown={(e) => {
        if (isBuild() && (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
          e.preventDefault();
          e.stopPropagation();
          setFinding(true);
        }
      }}
    >
      <Show when={isBuild() && finding()}>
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
      <Show when={isBuild() && runs().length >= 2}>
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
          if (isBuild()) syncWindowOnScroll();
        }}
      >
        <div class="cv-column" ref={(el) => watcher.observe(el)}>
          <Show when={empty()}>
            <h2 class="cv-empty">
              {draft().mode === "build"
                ? "What should change?"
                : props.pageId
                  ? "What do you want to know?"
                  : "What are you working on?"}
            </h2>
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
            <For each={handedAfter(-1)}>{(h) => <HandoffCard item={h} />}</For>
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
                    build={isBuild()}
                    onOpenFile={isBuild() ? openBuildFile : undefined}
                    onOpenDiff={isBuild() ? openBuildDiff : undefined}
                  />
                  <Show when={lastCopied() === run.id}>
                    <CopiedFrom />
                  </Show>
                  <For each={handedAfter(at())}>{(h) => <HandoffCard item={h} />}</For>
                </>
              );
            }}
          </For>
          <Show when={bottomPad() > 0}>
            <div class="wk-spacer" style={{ height: `${bottomPad()}px` }} aria-hidden="true" />
          </Show>
          {/* Slot after the last turn for queued messages (P2's Queue.tsx mounts here). */}
          <Show when={isBuild() && queue().messages.length > 0}>
            <section class="wk-queue" data-queue-slot aria-label="Queued messages">
              <div class="wk-queue-head">
                <span>
                  Queued ({queue().messages.length})<Show when={queue().held}> · Paused</Show>
                </span>
              </div>
              <ul class="wk-queue-list">
                <For each={queue().messages}>
                  {(m) => (
                    <li class="wk-queue-item">
                      <span class="wk-queue-text">{m.text}</span>
                      <Button kind="quiet" onClick={() => void sendQueuedNow(m.id)}>
                        Send now
                      </Button>
                      <Button kind="quiet" onClick={() => void removeQueued(m.id)}>
                        Remove
                      </Button>
                    </li>
                  )}
                </For>
              </ul>
            </section>
          </Show>
          <Show when={byHand().length > 0}>
            <HelperList
              title="Helpers you started"
              helpers={byHand()}
              nameOf={nameOf}
              surface={props}
              build={isBuild()}
              onOpenFile={isBuild() ? openBuildFile : undefined}
              onOpenDiff={isBuild() ? openBuildDiff : undefined}
            />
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
        <Permissions helpersOnly={isBuild()} />
        <Show when={isBuild() ? waitingChoices() : null}>
          {(w) => <QuestionDrawer runId={w().runId} asked={w().asked} />}
        </Show>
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
