import { createMemo, For, Show } from "solid-js";
import type { AgentRun } from "../../lib/contracts";
import { Button, Icon } from "../../ui";
import { siteName } from "../shell/sites";
import { lookingFor, lookUp, stopLookup } from "./lookup";
import { lookupIn } from "./lookup-words";
import { activeRun } from "./state";
import { isActive, isSource } from "./turn";

/** What was searched for in place of an answer, and what came of it. The answer is below. */
export function LookedUp(props: {
  run: AgentRun;
  /** The same question again, with the pages. */
  answer: AgentRun | undefined;
  onOpenUrl: (url: string) => void;
}) {
  const now = () => lookingFor(props.run.id);
  const words = () => lookupIn(props.run) ?? [];
  const named = () =>
    words()
      .map((w) => `“${w}”`)
      .join(" and ");
  const pages = createMemo(() => {
    const before = new Set(props.run.context.map((c) => c.id));
    return (props.answer?.context ?? []).filter(isSource).filter((c) => !before.has(c.id));
  });
  const going = () => {
    const step = now();
    if (!step) return "Looking it up";
    if (step.step === "search") return named() ? `Searching for ${named()}` : "Searching";
    return step.read > 0
      ? `Reading what it found, ${step.read} ${step.read === 1 ? "page" : "pages"} so far`
      : "Reading what it found";
  };
  return (
    <Show
      when={props.answer}
      fallback={
        <Show
          when={now() || isActive(props.run.state)}
          fallback={
            <p class="cv-state">
              Not looked up yet.{" "}
              <Show when={!activeRun()}>
                <Button kind="quiet" onClick={() => void lookUp(props.run)}>
                  Look it up
                </Button>
              </Show>
            </p>
          }
        >
          <p class="cv-state" role="status" data-turning="">
            {going()}
            <Show when={now()}>
              {" "}
              <Button kind="quiet" onClick={() => stopLookup(props.run.id)}>
                Stop
              </Button>
            </Show>
          </p>
        </Show>
      }
    >
      <details class="cv-work cv-looked">
        <summary>
          <Icon name="right" size={12} />
          <span>{named() ? `Searched for ${named()}` : "Searched the web"}</span>
        </summary>
        <ol>
          <For
            each={pages()}
            fallback={
              <li>
                <span>It found no page that it could read.</span>
              </li>
            }
          >
            {(page) => (
              <li>
                <button
                  type="button"
                  class="cv-link"
                  title={page.source.url}
                  onClick={() => props.onOpenUrl(page.source.url)}
                >
                  {page.source.title || siteName(page.source.url)}
                </button>
                <small>{siteName(page.source.url)}</small>
              </li>
            )}
          </For>
        </ol>
      </details>
    </Show>
  );
}
