import { createEffect, createMemo, createSignal, For, Index, Show } from "solid-js";
import { saveSession, setSession } from "../../lib/app-state";
import type { AgentApproval, AgentRun, ApprovalAnswer } from "../../lib/contracts";
import { Icon, showToast } from "../../ui";
import { MarkdownText } from "../markdown";
import { cardOf, showTag } from "../notebook/cards";
import { siteName, when } from "../shell/sites";
import { showNotebook } from "../shell/view";
import { type Citation, runCitations } from "./citations";
import { reveal, stopReveal } from "./reveal";
import { parts, stepWords, type Tool, workSummary } from "./steps";
import { isActive, replyText } from "./turn";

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
                  <span>{page.title}</span>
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
  setSession({ openNotebookId: page.notebookId, openNoteId: id });
  saveSession();
  showNotebook();
};
const openTag = (name: string) => {
  showTag(name);
  showNotebook();
};

/** What came back: text, the steps taken, and the passages the text points to. */
export function Reply(props: { run: AgentRun; onOpenUrl: (url: string) => void }) {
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
      <Show when={cited().found.length > 0 && !isActive(props.run.state)}>
        <Sources found={cited().found} open={open()} problem={problem()} onGo={(c) => void go(c)} />
      </Show>
    </div>
  );
}
