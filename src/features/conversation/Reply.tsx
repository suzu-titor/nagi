import { createEffect, createMemo, createSignal, For, Index, Match, Show, Switch } from "solid-js";
import { settings, workspace } from "../../lib/app-state";
import type { AgentApproval, AgentItem, AgentRun, ApprovalAnswer } from "../../lib/contracts";
import { Icon, showToast } from "../../ui";
import { MarkdownText } from "../markdown";
import { cardOf, showTag } from "../notebook/cards";
import { siteName, when } from "../shell/sites";
import { showNotebook } from "../shell/view";
import { type Citation, runCitations } from "./citations";
import { withoutCover } from "./cover-line";
import { PlanCard } from "./PlanCard";
import { RequestCard, useAnswers } from "./RequestCard";
import { reveal, stopReveal } from "./reveal";
import { isStep, type Row, rowsOf, type Step as StepItem, sameRows } from "./rows";
import { parts, stepWords, type Tool, workSummary } from "./steps";
import { TasksRow } from "./TasksRow";
import { TurnHead } from "./TurnHead";
import { isActive, replyText } from "./turn";
import { CompactedRow, GroupRow, StepRow } from "./WorkRow";

function Step(props: { step: Tool; live?: boolean }) {
  const words = () => stepWords(props.step, props.live);
  return (
    <>
      <span>{words().verb}</span>{" "}
      <Show when={words().title} fallback={<code>{words().detail}</code>}>
        <q>{words().detail}</q>
      </Show>
    </>
  );
}

function Work(props: { steps: Tool[]; live: boolean }) {
  return (
    <details class="cv-work">
      <summary>
        <Icon name="right" size={12} />
        <Show when={props.live && props.steps.at(-1)} fallback={workSummary(props.steps)}>
          {(step) => <Step step={step()} live />}
        </Show>
      </summary>
      <ol>
        <For each={props.steps}>
          {(step) => (
            <li>
              <Step step={step} />
            </li>
          )}
        </For>
      </ol>
    </details>
  );
}

const ANSWER: Record<ApprovalAnswer, string> = {
  allowed: "Allowed",
  refused: "Not allowed",
  expired: "Not answered",
};

/** What the person decided along the way, folded like the steps. */
function Answers(props: { questions: AgentApproval[] }) {
  const count = (answer: ApprovalAnswer) =>
    props.questions.filter((q) => q.answer === answer).length;
  /** "You allowed 2 requests, didn't allow 1". Only the first number says of what. */
  const summary = () => {
    const [yes, no, late] = [count("allowed"), count("refused"), count("expired")];
    const said = [
      yes && `You allowed ${yes}`,
      no && `${yes ? "didn't" : "You didn't"} allow ${no}`,
      late && `${late} ended before you answered`,
    ];
    return said
      .filter(Boolean)
      .join(", ")
      .replace(/\d+/, (n) => `${n} ${n === "1" ? "request" : "requests"}`);
  };
  return (
    <details class="cv-work">
      <summary>
        <Icon name="right" size={12} />
        {summary()}
      </summary>
      <ol>
        <For each={props.questions}>
          {(q) => (
            <li>
              <span>{ANSWER[q.answer as ApprovalAnswer]}</span> <code>{q.detail}</code>
              <Show when={q.said}>{(said) => <p dir="auto">You said: {said()}</p>}</Show>
            </li>
          )}
        </For>
      </ol>
    </details>
  );
}

const PROBLEM = {
  changed: "This page has changed since it was read. This is the passage as it was.",
  unmarked: "Nagi can't mark a passage in a PDF. This is the passage as it was read.",
  failed: "The page could not be opened. This is the passage as it was read.",
} as const;

/** The passages behind a reply, under the page each came from. */
function Sources(props: {
  found: Citation[];
  open: string | null;
  problem: keyof typeof PROBLEM | null;
  onGo: (c: Citation) => void;
}) {
  const pages = createMemo(() => {
    const by = new Map<string, Citation[]>();
    for (const c of props.found) by.set(c.page, [...(by.get(c.page) ?? []), c]);
    return [...by.values()];
  });
  const [wanted, setWanted] = createSignal(false);
  const shown = () => wanted() || props.problem !== null;
  return (
    <section class="cv-sources" aria-label="Sources">
      <button type="button" aria-expanded={shown()} onClick={() => setWanted(!shown())}>
        <Icon name={shown() ? "down" : "right"} size={12} />
        {props.found.length === 1 ? "1 source" : `${props.found.length} sources`}
      </button>
      <Show when={shown()}>
        <For each={pages()}>
          {(list) => {
            const page = list[0] as Citation;
            return (
              <div>
                <h4>
                  <button
                    type="button"
                    title="Show the first cited passage"
                    onClick={() => props.onGo(page)}
                  >
                    {page.title}
                  </button>
                  <small>{siteName(page.url)}</small>
                  <small>Read {when(page.capturedAt)}</small>
                </h4>
                <ol>
                  <For each={list}>
                    {(c) => (
                      <li data-open={props.open === c.id ? "" : undefined}>
                        <Show when={props.open === c.id && props.problem}>
                          {(why) => <p role="status">{PROBLEM[why()]}</p>}
                        </Show>
                        <button
                          type="button"
                          title="Show this passage on its page"
                          onClick={() => props.onGo(c)}
                        >
                          <span class="md-cite" data-open={props.open === c.id ? "" : undefined}>
                            {c.number}
                          </span>
                          <q>{c.text || c.url}</q>
                        </button>
                      </li>
                    )}
                  </For>
                </ol>
              </div>
            );
          }}
        </For>
      </Show>
    </section>
  );
}

/** A page or a tag that a reply names, in the notebook beside it. */
const openNote = (id: string) => {
  const page = cardOf(id);
  if (!page) return showToast("That page is not in this project any more.");
  showNotebook({ notebookId: page.notebookId, noteId: id });
};
const openTag = (name: string) => {
  showTag(name);
  showNotebook();
};

/** One row of a Build transcript, switched by kind so live updates keep local open state. */
function WorkItem(props: {
  row: Row;
  items: AgentItem[];
  under: ReadonlyMap<string, number[]>;
  runId: string;
  inWork: boolean;
  live: boolean;
  onOpenUrl: (url: string) => void;
  onOpenFile?: (path: string, line: number | null) => void;
  onOpenDiff?: (runId: string) => void;
  lookup: (id: string) => { number: number; label: string } | null;
  onCite: (id: string) => void;
}) {
  const first = () => props.items[props.row.at[0] ?? -1];
  const children = () => {
    const it = first();
    if (it?.kind !== "step") return [];
    return (props.under.get(it.id) ?? []).map((idx) => props.items[idx]).filter(isStep);
  };
  return (
    <Switch>
      <Match when={props.row.kind === "text" && first()?.kind === "text" ? first() : null}>
        {(it) => (
          <MarkdownText
            class={props.inWork ? "cv-text wk-mid-text" : "cv-text"}
            source={withoutCover((it() as Extract<AgentItem, { kind: "text" }>).text)}
            onOpenUrl={props.onOpenUrl}
            onOpenFile={props.onOpenFile}
            titleOf={(id) => cardOf(id)?.title.trim()}
            onOpenNote={openNote}
            onOpenTag={openTag}
            cite={props.lookup}
            onCite={props.onCite}
            code
          />
        )}
      </Match>
      <Match when={props.row.kind === "tasks" && first()?.kind === "tasks" ? first() : null}>
        {(it) => <TasksRow tasks={it() as Extract<AgentItem, { kind: "tasks" }>} />}
      </Match>
      <Match when={props.row.kind === "plan" && first()?.kind === "plan" ? first() : null}>
        {(it) => (
          <PlanCard
            plan={it() as Extract<AgentItem, { kind: "plan" }>}
            onOpenUrl={props.onOpenUrl}
            onOpenFile={props.onOpenFile}
          />
        )}
      </Match>
      <Match
        when={props.row.kind === "compacted" && first()?.kind === "compacted" ? first() : null}
      >
        {(it) => <CompactedRow item={it() as Extract<AgentItem, { kind: "compacted" }>} />}
      </Match>
      <Match when={props.row.kind === "group"}>
        <GroupRow
          indices={props.row.at}
          items={props.items}
          runId={props.runId}
          onOpenFile={props.onOpenFile}
          onOpenDiff={props.onOpenDiff}
        />
      </Match>
      <Match when={props.row.kind === "step" && isStep(first()) ? first() : null}>
        {(it) => {
          // When it joins a group it is read once more here before it goes.
          const step = createMemo((last: StepItem) => {
            const now = first();
            return isStep(now) ? now : last;
          }, it() as StepItem);
          return (
            <StepRow
              step={step()}
              runId={props.runId}
              live={props.live}
              children={children()}
              onOpenFile={props.onOpenFile}
              onOpenDiff={props.onOpenDiff}
            />
          );
        }}
      </Match>
    </Switch>
  );
}

/** Build timeline rendering: "Working for 12s" -> "Worked for 24s ›", work rows, inline approvals. */
function BuildReply(props: {
  run: AgentRun;
  onOpenUrl: (url: string) => void;
  onOpenFile?: (path: string, line: number | null) => void;
  onOpenDiff?: (runId: string) => void;
  lookup: (id: string) => { number: number; label: string } | null;
  onCite: (id: string) => void;
}) {
  const active = () => isActive(props.run.state);
  const rows = createMemo(() => rowsOf(props.run.transcript, !active()), undefined, {
    equals: sameRows,
  });
  const pending = createMemo(() => props.run.approvals.filter((q) => q.answer === null));
  const answers = useAnswers(pending);

  // Open while working or when an approval waits; folds once finished unless toggled by hand.
  const [choice, setChoice] = createSignal<boolean | null>(null);
  const open = () => {
    const manual = choice();
    if (manual !== null) return manual;
    return active() || pending().length > 0;
  };
  createEffect(() => {
    if (active()) setChoice(null);
  });

  const verbosity = () => settings()?.ai?.activityLog ?? "all";
  const visibleWork = createMemo(() => {
    const mode = verbosity();
    const list = rows().work;
    if (mode === "all") return list;
    if (mode === "none") return [];
    return list.filter((row) => {
      if (
        row.kind === "text" ||
        row.kind === "tasks" ||
        row.kind === "plan" ||
        row.kind === "compacted"
      ) {
        return true;
      }
      return row.at.some((idx) => {
        const it = props.run.transcript[idx];
        return it?.kind === "step" && (it.state === "failed" || it.state === "running");
      });
    });
  });

  const hasWork = () => visibleWork().length > 0 || active() || pending().length > 0;
  const showHead = () =>
    props.run.mode === "build" && (hasWork() || (props.run.startedAt !== null && !active()));

  /** Pending approvals matched to the row they belong under, or to the end of work. */
  const approvalsAt = createMemo(() => {
    const wait = pending();
    const byRow = new Map<number, AgentApproval[]>();
    const trailing: AgentApproval[] = [];
    if (wait.length === 0) return { byRow, trailing };
    const work = visibleWork();
    for (const q of wait) {
      let match = -1;
      for (let i = work.length - 1; i >= 0; i -= 1) {
        const r = work[i] as Row;
        if (r.kind !== "step" && r.kind !== "group") continue;
        const hits = r.at.some((idx) => {
          const it = props.run.transcript[idx];
          return isStep(it) && (it.detail === q.detail || it.name === q.name);
        });
        if (hits) {
          match = i;
          break;
        }
      }
      if (match >= 0) byRow.set(match, [...(byRow.get(match) ?? []), q]);
      else trailing.push(q);
    }
    return { byRow, trailing };
  });

  const renderApproval = (q: AgentApproval) => (
    <RequestCard
      inline
      question={{
        requestId: q.requestId,
        name: q.name,
        detail: q.detail,
        runId: props.run.id,
      }}
      asker="This conversation"
      project={workspace()?.name}
      answers={answers}
    />
  );

  const answered = () => props.run.approvals.filter((q) => q.answer !== null);

  return (
    <>
      <Show when={showHead()}>
        <TurnHead
          run={props.run}
          open={open()}
          canFold={visibleWork().length > 0 || answered().length > 0 || pending().length > 0}
          onToggle={() => setChoice(!open())}
        />
      </Show>
      <Show
        when={open() && (visibleWork().length > 0 || pending().length > 0 || answered().length > 0)}
      >
        <div class="wk-body">
          <Index each={visibleWork()}>
            {(row, idx) => (
              <>
                <WorkItem
                  row={row()}
                  items={props.run.transcript}
                  under={rows().under}
                  runId={props.run.id}
                  inWork
                  live={active() && idx === visibleWork().length - 1}
                  onOpenUrl={props.onOpenUrl}
                  onOpenFile={props.onOpenFile}
                  onOpenDiff={props.onOpenDiff}
                  lookup={props.lookup}
                  onCite={props.onCite}
                />
                <For each={approvalsAt().byRow.get(idx) ?? []}>{renderApproval}</For>
              </>
            )}
          </Index>
          <For each={approvalsAt().trailing}>{renderApproval}</For>
          <Show when={answered().length > 0}>
            <Answers questions={answered()} />
          </Show>
        </div>
      </Show>
      <Show when={rows().answer.length > 0}>
        <div class="wk-answer">
          <Index each={rows().answer}>
            {(row) => (
              <WorkItem
                row={row()}
                items={props.run.transcript}
                under={rows().under}
                runId={props.run.id}
                inWork={false}
                live={false}
                onOpenUrl={props.onOpenUrl}
                onOpenFile={props.onOpenFile}
                onOpenDiff={props.onOpenDiff}
                lookup={props.lookup}
                onCite={props.onCite}
              />
            )}
          </Index>
        </div>
      </Show>
    </>
  );
}

/** What came back: text, the steps taken, and the passages the text points to. */
export function Reply(props: {
  run: AgentRun;
  onOpenUrl: (url: string) => void;
  /** Enables Build's timeline, code blocks, and file links. Browse and Research stay unchanged. */
  build?: boolean;
  onOpenFile?: (path: string, line: number | null) => void;
  onOpenDiff?: (runId: string) => void;
}) {
  const cited = createMemo(() => runCitations(props.run, replyText(props.run)));
  const [open, setOpen] = createSignal<string | null>(null);
  const [problem, setProblem] = createSignal<keyof typeof PROBLEM | null>(null);
  const shownParts = createMemo(() => parts(props.run.transcript));
  const textOf = (at: number) => {
    const part = shownParts()[at];
    return part?.kind === "text" ? part.text : "";
  };
  const stepsOf = (at: number) => {
    const part = shownParts()[at];
    return part?.kind === "work" ? part.steps : [];
  };
  const lookup = (id: string) => {
    const c = cited().found.find((x) => x.id === id);
    return c ? { number: c.number, label: `${c.title}: ${c.text.slice(0, 160)}` } : null;
  };
  let text!: HTMLDivElement;
  // Marks the numbers in the text whose passage is on show.
  createEffect(() => {
    const id = open();
    // The text is drawn again when it changes, and its markers with it.
    shownParts();
    cited();
    for (const mark of text.querySelectorAll<HTMLElement>("a.md-cite")) {
      const on = id !== null && mark.getAttribute("href") === `nagi:cite/${id}`;
      mark.toggleAttribute("data-open", on);
      mark.setAttribute("aria-expanded", String(on));
    }
  });
  const go = async (c: Citation) => {
    setOpen(c.id);
    setProblem(null);
    if (!c.text) {
      props.onOpenUrl(c.url);
      return;
    }
    const result = await reveal({ url: c.url, text: c.text, tabId: c.tabId });
    if (open() !== c.id) return;
    if (result !== "shown" && result !== "stopped") setProblem(result);
  };
  const goTo = (id: string) => {
    const c = cited().found.find((x) => x.id === id);
    if (c) void go(c);
  };
  const answered = () => props.run.approvals.filter((q) => q.answer !== null);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape from a marker or source inside
    <div
      class="cv-reply"
      ref={text}
      aria-busy={isActive(props.run.state)}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open()) return;
        e.stopPropagation();
        stopReveal();
        setOpen(null);
        setProblem(null);
      }}
    >
      <Show
        when={props.build}
        fallback={
          <>
            {/* By position, so what is already on screen stays when more arrives. */}
            <Index each={shownParts()}>
              {(part, i) => (
                <Show
                  when={part().kind === "text"}
                  fallback={
                    <Work
                      steps={stepsOf(i)}
                      live={isActive(props.run.state) && i === shownParts().length - 1}
                    />
                  }
                >
                  <MarkdownText
                    class="cv-text"
                    source={textOf(i)}
                    onOpenUrl={props.onOpenUrl}
                    titleOf={(id) => cardOf(id)?.title.trim()}
                    onOpenNote={openNote}
                    onOpenTag={openTag}
                    cite={lookup}
                    onCite={goTo}
                  />
                </Show>
              )}
            </Index>
            <Show when={answered().length > 0}>
              <Answers questions={answered()} />
            </Show>
          </>
        }
      >
        <BuildReply
          run={props.run}
          onOpenUrl={props.onOpenUrl}
          onOpenFile={props.onOpenFile}
          onOpenDiff={props.onOpenDiff}
          lookup={lookup}
          onCite={goTo}
        />
      </Show>
      <Show when={cited().found.length > 0 && !isActive(props.run.state)}>
        <Sources found={cited().found} open={open()} problem={problem()} onGo={(c) => void go(c)} />
      </Show>
    </div>
  );
}
