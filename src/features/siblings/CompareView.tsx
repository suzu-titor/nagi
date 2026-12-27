/** What each model made of the same task, side by side, and the choice of one. */
import { createSignal, Index, Show } from "solid-js";
import type { JobResult } from "../../lib/commands/beside";
import { Button, Dialog } from "../../ui";
import { DiffView } from "../build/DiffView";
import { withoutCover } from "../conversation/cover-line";
import { inWords } from "../conversation/message";
import { ProviderMark } from "../conversation/ProviderMark";
import { conversation } from "../conversation/state";
import { files, STATE } from "../conversation/words";
import { MarkdownText } from "../markdown/MarkdownText";
import { formatWorkingDuration } from "../shell/threads";
import { nameOf } from "./start";
import { goOnWith, goTo, setComparing, useResults, works } from "./state";

const called = (r: JobResult) =>
  r.provider ? nameOf({ provider: r.provider, model: r.model }) : "Not begun";

/** Two of the same name are told apart by their place. */
function names(all: JobResult[]): string[] {
  const plain = all.map(called);
  return plain.map((name, i) =>
    plain.indexOf(name) === plain.lastIndexOf(name) ? name : `${name}, ${i + 1}`,
  );
}

function Facts(props: { of: JobResult }) {
  const sum = (key: "added" | "removed") => props.of.files.reduce((n, f) => n + f[key], 0);
  const took = () =>
    props.of.startedAt && props.of.endedAt
      ? formatWorkingDuration(props.of.startedAt, props.of.endedAt)
      : null;
  return (
    <p class="jb-facts">
      <span>{props.of.state ? STATE[props.of.state] : "Not begun"}</span>
      <Show when={took()}>{(time) => <span>{time()}</span>}</Show>
      <Show when={props.of.files.length} fallback={<span>No changes</span>}>
        <span>
          {files(props.of.files.length)} <ins>+{sum("added")}</ins> <del>−{sum("removed")}</del>
        </span>
      </Show>
    </p>
  );
}

export function CompareView(props: { threadId: string; onOpenUrl: (url: string) => void }) {
  const { results, problem, load } = useResults(props.threadId);
  const [choosing, setChoosing] = createSignal<JobResult | null>(null);
  const all = () => results() ?? [];
  const name = (r: JobResult) =>
    names(all())[all().findIndex((o) => o.thread.id === r.thread.id)] ?? called(r);
  return (
    <Dialog
      open
      title={conversation.open?.thread.title ?? "Compare"}
      onClose={() => setComparing(false)}
    >
      <div class="jb-compare">
        <Show when={!results() && !problem()}>
          <p class="jb-none" role="status">
            Looking at what they made…
          </p>
        </Show>
        <Show when={!results() && problem()}>
          {(e) => (
            <p class="jb-none" role="alert">
              {inWords(e())}{" "}
              <button type="button" class="cv-link" onClick={() => void load()}>
                Try again
              </button>
            </p>
          )}
        </Show>
        <Index each={all()}>
          {(r) => (
            <section class="jb-result" aria-label={name(r())}>
              <header>
                <Show when={r().provider}>{(id) => <ProviderMark id={id()} />}</Show>
                <h3>{name(r())}</h3>
                <Button data-size="small" kind="quiet" onClick={() => goTo(r().thread.id)}>
                  Open
                </Button>
                <Button data-size="small" onClick={() => setChoosing(r())}>
                  Use this one
                </Button>
              </header>
              <Facts of={r()} />
              <Show when={r().state === "failed" && r().message}>
                {(why) => <p class="jb-problem">{why()}</p>}
              </Show>
              <Show when={withoutCover(r().said ?? "").trim()}>
                {(said) => (
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls
                  <section class="jb-said" tabindex={0} aria-label="What it said">
                    <MarkdownText source={said()} class="jb-words" onOpenUrl={props.onOpenUrl} />
                  </section>
                )}
              </Show>
              <Show when={r().diff}>{(diff) => <DiffView diff={diff()} closed wrap />}</Show>
              <Show when={r().cut}>
                <p class="jb-none">There is more. Open the conversation to see all of it.</p>
              </Show>
            </section>
          )}
        </Index>
      </div>
      <Show when={choosing()}>
        {(one) => (
          <Choosing one={one()} all={all()} name={name} onClose={() => setChoosing(null)} />
        )}
      </Show>
    </Dialog>
  );
}

function Choosing(props: {
  one: JobResult;
  all: JobResult[];
  name: (r: JobResult) => string;
  onClose: () => void;
}) {
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  const rest = () => props.all.filter((r) => r.thread.id !== props.one.thread.id);
  const said = (list: JobResult[]) => {
    const words = list.map(props.name);
    const last = words.pop();
    return words.length ? `${words.join(", ")} and ${last}` : (last ?? "");
  };
  const stopped = () => rest().filter(works);
  const go = async (tidy: boolean) => {
    if (busy()) return;
    setBusy(true);
    setProblem(null);
    try {
      await goOnWith(props.one, props.all, tidy);
    } catch (e) {
      setProblem(inWords(e));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      title={`Go on with ${props.name(props.one)}?`}
      onClose={() => !busy() && props.onClose()}
      footer={
        <>
          <Button disabled={busy()} onClick={() => void go(false)}>
            Keep the others
          </Button>
          <Button kind="primary" disabled={busy()} onClick={() => void go(true)}>
            {busy() ? "Tidying…" : "Tidy the others away"}
          </Button>
        </>
      }
    >
      <div class="jb-choosing">
        <p>
          {said(rest())} can go to the archive. Their folders are removed, and what they changed
          stays on their branches, so nothing is lost.
        </p>
        <Show when={stopped().length}>
          <p>
            {said(stopped())} {stopped().length > 1 ? "are" : "is"} still working. Tidying stops
            that first.
          </p>
        </Show>
        <Show when={problem()}>{(text) => <p role="alert">{text()}</p>}</Show>
      </div>
    </Dialog>
  );
}
