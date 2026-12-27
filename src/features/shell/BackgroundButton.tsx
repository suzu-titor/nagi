/**
 * Who is at work and how it is going, in the corner of the window in every mode. In You Time
 * it is always there. Anywhere else it comes when there is something to say.
 */
import { createMemo, createSignal, For, Show } from "solid-js";
import { workspaces } from "../../lib/app-state";
import type { OpenQuestion, ThreadSummary } from "../../lib/contracts";
import { Button, IconButton, Popover } from "../../ui";
import { RequestCard, useAnswers } from "../conversation/RequestCard";
import { saying } from "../handoff/words";
import { lookupIn, workState } from "./lookups";
import { rail, useRail } from "./rail";
import { arriving, putOff, requests, useCorner } from "./requests";
import { StateGlyph } from "./StateGlyph";
import { OriginMark } from "./ThreadRow";
import { ago, type ThreadState, threadState } from "./threads";
import type { ShellActions } from "./types";
import {
  type Background,
  background,
  cameFrom,
  goTo,
  inShort,
  inYouTime,
  leaveYouTime,
  useSteps,
} from "./you-time";

const PARTS: { key: keyof Background; title: string }[] = [
  { key: "needs", title: "Needs you" },
  { key: "running", title: "Running" },
  { key: "stopped", title: "Stopped" },
  { key: "finished", title: "Finished" },
];
const SIGN: Record<keyof Background, ThreadState> = {
  needs: "approval",
  running: "working",
  stopped: "failed",
  finished: "done",
};

/** What waits for a yes or no, wherever it is. The name leads to its conversation. */
function Requests(props: { all: readonly OpenQuestion[]; onGo: (t: ThreadSummary) => void }) {
  const answers = useAnswers(() => props.all);
  return (
    <For each={props.all}>
      {(q) => {
        const asker = () => q.helper ?? q.title;
        const thread = () => rail.threads.find((t) => t.id === q.threadId);
        return (
          <RequestCard
            question={q}
            asker={asker()}
            project={workspaces().find((w) => w.id === q.workspaceId)?.name}
            place={q.place}
            answers={answers}
            name={
              <Show when={thread()} fallback={<strong dir="auto">{asker()}</strong>}>
                {(t) => (
                  <button
                    type="button"
                    class="yt-asker"
                    dir="auto"
                    title={q.helper ? `Open ${q.title}` : "Open this conversation"}
                    onClick={() => props.onGo(t())}
                  >
                    {asker()}
                  </button>
                )}
              </Show>
            }
          />
        );
      }}
    </For>
  );
}

export function BackgroundButton(props: { actions: ShellActions }) {
  let anchor!: HTMLSpanElement;
  const now = useRail();
  const steps = useSteps();
  const stepOf = (t: ThreadSummary) => {
    const lookup = lookupIn(t.id);
    // It says more than "Working" or "Finished", as long as it is what happened last.
    const speaks = lookup && (lookup.state === "working" || workState(t) !== threadState(t, null));
    return speaks ? saying(lookup) : steps(t);
  };
  const [open, setOpen] = createSignal(false);
  const all = createMemo(() => background(rail.threads));
  const most = () => PARTS.find(({ key }) => all()[key].length > 0)?.key;
  const projectOf = (t: ThreadSummary) => workspaces().find((w) => w.id === t.workspaceId)?.name;

  useCorner();
  const came = () => !open() && arriving().length > 0;
  /** A conversation whose request is shown needs no row that says it has one. */
  const rowsOf = (key: keyof Background) =>
    key === "needs"
      ? all().needs.filter((t) => !requests().some((q) => q.threadId === t.id))
      : all()[key];
  const some = (key: keyof Background) =>
    rowsOf(key).length > 0 || (key === "needs" && requests().length > 0);
  const go = (t: ThreadSummary) => {
    setOpen(false);
    goTo(t, props.actions);
  };
  const waiting = () => {
    const n = arriving().length;
    return n === 1 ? "A build needs you" : `${n} requests need you`;
  };

  const Row = (p: { thread: ThreadSummary }) => (
    <li>
      <button type="button" class="yt-row" onClick={() => go(p.thread)}>
        <StateGlyph state={workState(p.thread)} unread={p.thread.unread} />
        <span class="yt-name" dir="auto">
          {p.thread.title}
        </span>
        <span class="yt-end">
          <Show when={p.thread.origin}>{(origin) => <OriginMark origin={origin()} />}</Show>
          <span title={ago(p.thread.activeAt, now()).long}>
            {ago(p.thread.activeAt, now()).short}
          </span>
        </span>
        <span class="yt-about" dir="auto">
          {projectOf(p.thread) ? `${projectOf(p.thread)}: ` : ""}
          {stepOf(p.thread)}
          <Show when={p.thread.helpersActive > 0}>
            {`, with ${p.thread.helpersActive} ${p.thread.helpersActive === 1 ? "helper" : "helpers"}`}
          </Show>
        </span>
      </button>
    </li>
  );

  return (
    <Show when={inYouTime() || open() || came() || most()}>
      <span ref={anchor} class="yt-button">
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open()}
          aria-label={`In the background: ${inShort(all())}`}
          title="What runs in the background"
          onClick={() => {
            putOff();
            setOpen((v) => !v);
          }}
        >
          <Show when={most()}>
            {(key) => (
              <StateGlyph
                state={SIGN[key()]}
                unread={key() === "finished" || key() === "stopped"}
              />
            )}
          </Show>
          {inShort(all())}
        </button>
        <Show when={came()}>
          <Popover quiet anchor={anchor} label={waiting()} onClose={putOff}>
            <header class="yt-came">
              <h2>{waiting()}</h2>
              <IconButton icon="close" size={14} label="Answer later" onClick={putOff} />
            </header>
            <div class="yt-list">
              <Requests all={arriving()} onGo={go} />
            </div>
          </Popover>
        </Show>
        <Show when={open()}>
          <Popover anchor={anchor} label="In the background" onClose={() => setOpen(false)}>
            <h2>In the background</h2>
            <div class="yt-list">
              <For each={PARTS.filter(({ key }) => some(key))}>
                {({ key, title }) => (
                  <section>
                    <h3>{title}</h3>
                    <Show when={key === "needs"}>
                      <Requests all={requests()} onGo={go} />
                    </Show>
                    <ul>
                      <For each={rowsOf(key)}>{(t) => <Row thread={t} />}</For>
                    </ul>
                  </section>
                )}
              </For>
              <Show when={!PARTS.some(({ key }) => some(key))}>
                <p>Nothing is running. Work you start in a project shows here while you browse.</p>
              </Show>
            </div>
            <Show when={inYouTime()}>
              <footer>
                <Button
                  kind="quiet"
                  data-size="small"
                  onClick={() => void leaveYouTime(props.actions)}
                >
                  {cameFrom() ? `Back to ${cameFrom()?.name}` : "Leave You Time"}
                </Button>
              </footer>
            </Show>
          </Popover>
        </Show>
      </span>
    </Show>
  );
}
