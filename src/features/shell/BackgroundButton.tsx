/** In You Time: how the work left behind is doing, in the corner of the window. */
import { createMemo, createSignal, For, Show } from "solid-js";
import { workspaces } from "../../lib/app-state";
import type { ThreadSummary } from "../../lib/contracts";
import { Button, Popover } from "../../ui";
import { rail, useRail } from "./rail";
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

export function BackgroundButton(props: { actions: ShellActions }) {
  let anchor!: HTMLSpanElement;
  const now = useRail();
  const stepOf = useSteps();
  const [open, setOpen] = createSignal(false);
  const all = createMemo(() => background(rail.threads));
  const most = () => PARTS.find(({ key }) => all()[key].length > 0)?.key;
  const projectOf = (t: ThreadSummary) => workspaces().find((w) => w.id === t.workspaceId)?.name;

  const Row = (p: { thread: ThreadSummary }) => (
    <li>
      <button
        type="button"
        class="yt-row"
        onClick={() => {
          setOpen(false);
          void goTo(p.thread, props.actions);
        }}
      >
        <StateGlyph state={threadState(p.thread, null)} unread={p.thread.unread} />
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
          {projectOf(p.thread)}: {stepOf(p.thread)}
        </span>
      </button>
    </li>
  );

  return (
    <span ref={anchor} class="yt-button">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open()}
        aria-label={`In the background: ${inShort(all())}`}
        title="What runs in the background"
        onClick={() => setOpen((v) => !v)}
      >
        <Show when={most()}>
          {(key) => (
            <StateGlyph state={SIGN[key()]} unread={key() === "finished" || key() === "stopped"} />
          )}
        </Show>
        {inShort(all())}
      </button>
      <Show when={open()}>
        <Popover anchor={anchor} label="In the background" onClose={() => setOpen(false)}>
          <h2>In the background</h2>
          <div class="yt-list">
            <For each={PARTS.filter(({ key }) => all()[key].length > 0)}>
              {({ key, title }) => (
                <section>
                  <h3>{title}</h3>
                  <ul>
                    <For each={all()[key]}>{(t) => <Row thread={t} />}</For>
                  </ul>
                </section>
              )}
            </For>
            <Show when={!most()}>
              <p>Nothing is running. Work you start in a project shows here while you browse.</p>
            </Show>
          </div>
          <footer>
            <Button kind="quiet" data-size="small" onClick={() => void leaveYouTime(props.actions)}>
              {cameFrom() ? `Back to ${cameFrom()?.name}` : "Leave You Time"}
            </Button>
          </footer>
        </Popover>
      </Show>
    </span>
  );
}
