/**
 * Who is at work and how it is going, in every mode, in the corner of the window. It comes when
 * there is something to say, or somewhere to go back to.
 */
import { createMemo, createSignal, For, Show } from "solid-js";
import { workspaces } from "../../lib/app-state";
import type { OpenQuestion, ThreadSummary } from "../../lib/contracts";
import { Button, Icon, IconButton, Popover, rowsMove } from "../../ui";
import { RequestCard, useAnswers } from "../conversation/RequestCard";
import { saying } from "../handoff/words";
import { SpaceMark, spaceHere, spaceOf } from "../spaces";
import {
  atWork,
  type Background,
  background,
  canDismiss,
  dismiss,
  goTo,
  inShort,
  mostPressing,
  SIGN,
  useAtWork,
  useSteps,
} from "./at-work";
import { lookupIn, workState } from "./lookups";
import { arriving, putOff, requests, useCorner } from "./requests";
import { StateGlyph } from "./StateGlyph";
import { OriginMark } from "./ThreadRow";
import { ago, threadState } from "./threads";
import type { ShellActions } from "./types";
import { cameFrom, goBack, visitFrom } from "./way-back";

const PARTS: { key: keyof Background; title: string }[] = [
  { key: "needs", title: "Needs you" },
  { key: "running", title: "Running" },
  { key: "stopped", title: "Stopped" },
  { key: "finished", title: "Finished" },
];

/** What waits for a yes or no, wherever it is. The name leads to its conversation. */
function Requests(props: { all: readonly OpenQuestion[]; onGo: (t: ThreadSummary) => void }) {
  const answers = useAnswers(() => props.all);
  return (
    <For each={props.all}>
      {(q) => {
        const asker = () => q.helper ?? q.title;
        const thread = () => atWork().find((t) => t.id === q.threadId);
        return (
          <RequestCard
            question={q}
            asker={asker()}
            project={workspaces().find((w) => w.id === q.workspaceId)?.name}
            place={q.place}
            answers={answers}
            onOpen={() => {
              const its = thread();
              if (its) props.onGo(its);
            }}
            name={
              <Show when={thread()} fallback={<strong dir="auto">{asker()}</strong>}>
                {(t) => (
                  <button
                    type="button"
                    class="aw-asker"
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
  const now = useAtWork();
  const steps = useSteps();
  const stepOf = (t: ThreadSummary) => {
    const lookup = lookupIn(t.id);
    // It says more than "Working" or "Finished", as long as it is what happened last.
    const speaks = lookup && (lookup.state === "working" || workState(t) !== threadState(t, null));
    return speaks ? saying(lookup) : steps(t);
  };
  const [open, setOpen] = createSignal(false);
  const all = createMemo(() => background(atWork()));
  const most = () => mostPressing(all());
  const placeOf = (t: ThreadSummary) => workspaces().find((w) => w.id === t.workspaceId);
  /** The mode it belongs to, when that is not the one on screen. */
  const elsewhere = (t: ThreadSummary) => {
    const space = spaceOf(placeOf(t));
    return space?.id === spaceHere()?.id ? undefined : space;
  };
  /** Back is all there is to press while nothing goes on. */
  const onlyBack = () => (most() || open() || came() ? null : visitFrom());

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

  /** What has ended or only asks, and may be put away unread. */
  const ended = () => PARTS.flatMap(({ key }) => rowsOf(key)).filter(canDismiss);
  /** With nothing more pressing, one press beside the words puts all of it away. */
  const puttable = () =>
    ended().length > 0 &&
    most() !== "running" &&
    requests().length === 0 &&
    all().needs.every(canDismiss);

  const Row = (p: { thread: ThreadSummary }) => (
    <li class="aw-item">
      <button type="button" class="aw-row" onClick={() => go(p.thread)}>
        <StateGlyph state={workState(p.thread)} unread={p.thread.unread} />
        <span class="aw-name" dir="auto">
          {p.thread.title}
        </span>
        <span class="aw-end">
          <Show when={p.thread.origin}>{(origin) => <OriginMark origin={origin()} />}</Show>
          <span title={ago(p.thread.activeAt, now()).long}>
            {ago(p.thread.activeAt, now()).short}
          </span>
        </span>
        <span class="aw-about" dir="auto">
          <Show when={elsewhere(p.thread)}>
            {(space) => <SpaceMark space={space()} size={11} />}
          </Show>
          {placeOf(p.thread) ? `${placeOf(p.thread)?.name}: ` : ""}
          {stepOf(p.thread)}
          <Show when={p.thread.helpersActive > 0}>
            {`, with ${p.thread.helpersActive} ${p.thread.helpersActive === 1 ? "helper" : "helpers"}`}
          </Show>
        </span>
      </button>
      <Show when={canDismiss(p.thread)}>
        <IconButton
          icon="close"
          size={13}
          label="Dismiss"
          aria-description={p.thread.title}
          onClick={() => dismiss([p.thread])}
        />
      </Show>
    </li>
  );

  return (
    <Show when={open() || came() || most() || onlyBack()}>
      <span ref={anchor} class="aw-button">
        <Show
          when={!onlyBack()}
          fallback={
            <button
              type="button"
              class="aw-back"
              title={`Back to ${onlyBack()?.name}`}
              onClick={() => void goBack(props.actions)}
            >
              <Icon name="undo" size={13} />
              <span class="sb-label" dir="auto">{`Back to ${onlyBack()?.name}`}</span>
            </button>
          }
        >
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
          <Show when={puttable()}>
            <IconButton
              class="aw-dismiss"
              icon="close"
              size={12}
              label="Dismiss"
              onClick={() => {
                setOpen(false);
                dismiss(ended());
              }}
            />
          </Show>
        </Show>
        <Show when={came()}>
          <Popover quiet size="narrow" anchor={anchor} label={waiting()} onClose={putOff}>
            <header class="aw-came">
              <h2>{waiting()}</h2>
              <IconButton icon="close" size={14} label="Answer later" onClick={putOff} />
            </header>
            <div class="aw-list">
              <Requests all={arriving()} onGo={go} />
            </div>
          </Popover>
        </Show>
        <Show when={open()}>
          <Popover anchor={anchor} label="In the background" onClose={() => setOpen(false)}>
            <header class="aw-head">
              <h2>In the background</h2>
              <Show when={ended().length > 1}>
                <Button kind="quiet" data-size="small" onClick={() => dismiss(ended())}>
                  Dismiss all
                </Button>
              </Show>
            </header>
            <div class="aw-list">
              <For each={PARTS.filter(({ key }) => some(key))}>
                {({ key, title }) => (
                  <section>
                    <h3>{title}</h3>
                    <Show when={key === "needs"}>
                      <Requests all={requests()} onGo={go} />
                    </Show>
                    <ul ref={rowsMove}>
                      <For each={rowsOf(key)}>{(t) => <Row thread={t} />}</For>
                    </ul>
                  </section>
                )}
              </For>
              <Show when={!PARTS.some(({ key }) => some(key))}>
                <p>
                  Nothing is running. Work you start goes on when you turn to another mode, and
                  shows here.
                </p>
              </Show>
            </div>
            <Show when={cameFrom()}>
              {(from) => (
                <footer>
                  <Button
                    kind="quiet"
                    icon="undo"
                    data-size="small"
                    onClick={() => {
                      setOpen(false);
                      void goBack(props.actions);
                    }}
                  >
                    {`Back to ${from().name}`}
                  </Button>
                </footer>
              )}
            </Show>
          </Popover>
        </Show>
      </span>
    </Show>
  );
}
