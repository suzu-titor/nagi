import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import type { AgentRun, ApprovalAnswer } from "../../lib/contracts";
import { Icon } from "../../ui";
import { MarkdownText } from "../markdown";
import { siteName, when } from "../shell/sites";
import { type Citation, runCitations } from "./citations";
import { reveal } from "./reveal";
import { parts, type Tool, workSummary } from "./steps";
import { isActive, replyText } from "./turn";

function Work(props: { steps: Tool[]; live: boolean }) {
  const last = () => props.steps.at(-1) as Tool;
  return (
    <details class="cv-work">
      <summary>
        <Icon name="right" size={12} />
        <Show when={props.live} fallback={workSummary(props.steps)}>
          <span>{last().name}</span> <code>{last().detail}</code>
        </Show>
      </summary>
      <ol>
        <For each={props.steps}>
          {(s) => (
            <li>
              <span>{s.name}</span> <code>{s.detail}</code>
            </li>
          )}
        </For>
      </ol>
    </details>
  );
}

const ANSWER: Record<ApprovalAnswer, string> = {
  allowed: "You allowed",
  refused: "You didn't allow",
  expired: "Ended before you answered:",
};

const PROBLEM = {
  changed: "This page has changed since it was read. This is the passage as it was.",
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
    for (const c of props.found) by.set(c.source.id, [...(by.get(c.source.id) ?? []), c]);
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
            const page = (list[0] as Citation).source;
            return (
              <div>
                <h4>
                  <span>{page.title}</span>
                  <small>{siteName(page.source.url)}</small>
                  <small>Read {when(page.source.capturedAt)}</small>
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
                          <q>{c.block.text}</q>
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

/** What came back: text, the steps taken, and the passages the text points to. */
export function Reply(props: { run: AgentRun; onOpenUrl: (url: string) => void }) {
  const cited = createMemo(() => runCitations(props.run, replyText(props.run)));
  const [open, setOpen] = createSignal<string | null>(null);
  const [problem, setProblem] = createSignal<keyof typeof PROBLEM | null>(null);
  const shownParts = createMemo(() => parts(props.run.transcript));
  const lookup = (id: string) => {
    const c = cited().found.find((x) => x.id === id);
    return c
      ? { number: c.number, label: `${c.source.title}: ${c.block.text.slice(0, 160)}` }
      : null;
  };
  let text!: HTMLDivElement;
  // Marks the numbers in the text whose passage is on show.
  createEffect(() => {
    const id = open();
    for (const mark of text.querySelectorAll<HTMLElement>("a.md-cite")) {
      const on = id !== null && mark.getAttribute("href") === `nagi:cite/${id}`;
      mark.toggleAttribute("data-open", on);
      mark.setAttribute("aria-expanded", String(on));
    }
  });
  const go = async (c: Citation) => {
    setOpen(c.id);
    setProblem(null);
    const { source } = c.source;
    const result = await reveal({ url: source.url, text: c.block.text, tabId: c.source.tabId });
    if (open() !== c.id) return;
    if (result !== "shown") setProblem(result);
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
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open()) return;
        e.stopPropagation();
        setOpen(null);
        setProblem(null);
      }}
    >
      <For each={shownParts()}>
        {(part, i) => (
          <Switch>
            <Match when={part.kind === "text" && part}>
              {(p) => (
                <MarkdownText
                  class="cv-text"
                  source={p().text}
                  onOpenUrl={props.onOpenUrl}
                  cite={lookup}
                  onCite={goTo}
                />
              )}
            </Match>
            <Match when={part.kind === "work" && part}>
              {(p) => (
                <Work
                  steps={p().steps}
                  live={isActive(props.run.state) && i() === shownParts().length - 1}
                />
              )}
            </Match>
          </Switch>
        )}
      </For>
      <For each={answered()}>
        {(q) => (
          <p class="cv-answered">
            {ANSWER[q.answer as ApprovalAnswer]} {q.name} <code>{q.detail}</code>
          </p>
        )}
      </For>
      <Show when={cited().found.length > 0 && !isActive(props.run.state)}>
        <Sources found={cited().found} open={open()} problem={problem()} onGo={(c) => void go(c)} />
      </Show>
    </div>
  );
}
