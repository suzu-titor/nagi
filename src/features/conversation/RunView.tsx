import { createResource, createSignal, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { AgentRun } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { showToast } from "../../ui";
import type { ConversationProps } from "./Conversation";
import { briefFrom, toNote } from "./citations";
import { HandOver, type Helper, HelperList } from "./Helpers";
import { Offer, offered } from "./Offer";
import { Proposal } from "./Proposal";
import { Reply } from "./Reply";
import { activeRun, prepareBuild } from "./state";
import { isActive, isSource, replyText } from "./turn";
import { files, firstLine, REVIEW, STATE } from "./words";

/** A message, what came back, and what can be done with it. */
export function RunView(props: {
  run: AgentRun;
  helpers: Helper[];
  nameOf: (runId: string) => string;
  surface: ConversationProps;
  last: boolean;
}) {
  const [sent, setSent] = createSignal(false);
  const [handing, setHanding] = createSignal(false);
  const active = () => isActive(props.run.state);
  /** Set when it was still going as it came on screen, so what arrives is shown arriving. */
  const live = isActive(props.run.state);
  const reply = () => replyText(props.run);
  /** The exact text, fetched only when someone wants to see it. */
  const [prompt] = createResource(
    () => sent() && props.run.id,
    (runId) => call("run_prompt", { runId }),
  );
  /** Pages the message was about, once each. */
  const about = () => [
    ...new Set(props.run.context.filter((c) => c.kind !== "result").map((c) => `“${c.title}”`)),
  ];
  const title = () =>
    props.run.context.find(isSource)?.title ?? firstLine(props.run.text) ?? "Reply";

  const save = async () => {
    const { body, sources } = toNote(reply(), props.run.context);
    if (await props.surface.onSaveToNotebook({ title: title(), body, sources })) {
      showToast("Saved to notebook");
    }
  };
  const copy = async () => {
    await navigator.clipboard.writeText(reply());
    showToast("Copied");
  };
  const build = () => {
    prepareBuild([briefFrom(props.run)]);
    props.surface.onBuild();
  };
  const [looking, setLooking] = createSignal(false);
  const research = async () => {
    setLooking(true);
    const { researchThis } = await import("../handoff/start");
    await researchThis(props.run).finally(() => setLooking(false));
  };
  /** What stands above these already, larger. */
  const offer = () => (props.last ? offered(props.run) : null);
  const outcome = () => {
    const { review, acceptedPaths, mode, state } = props.run;
    if (mode === "ask" || review === "open") return null;
    if (review === "accepted" && acceptedPaths.length) {
      return `Added ${files(acceptedPaths.length)} to your project`;
    }
    return REVIEW[review] ?? (state === "done" ? "No files were changed" : null);
  };

  return (
    <article class="cv-run" data-mode={props.run.mode} data-live={live ? "" : undefined}>
      <div class="cv-mine">
        <p>{props.run.text}</p>
        <Show when={about().length > 0 || props.run.earlier.length > 0}>
          <button
            type="button"
            class="cv-link"
            aria-expanded={sent()}
            title="Show exactly what was sent"
            onClick={() => setSent((v) => !v)}
          >
            {about().length > 0 ? `With ${about().join(", ")}` : "What was sent"}
          </button>
        </Show>
      </div>
      <Show when={sent()}>
        <div class="cv-detail">
          <pre>{prompt.error ? "What was sent could not be loaded." : prompt()}</pre>
        </div>
      </Show>

      <Reply run={props.run} onOpenUrl={props.surface.onOpenUrl} />

      <Show when={props.helpers.length > 0}>
        <HelperList
          title={props.helpers.length === 1 ? "1 helper" : `${props.helpers.length} helpers`}
          helpers={props.helpers}
          nameOf={props.nameOf}
          surface={props.surface}
        />
      </Show>

      <Show when={active() || props.run.state !== "done" || props.run.message}>
        <p
          class="cv-state"
          role="status"
          data-turning={props.run.state === "running" ? "" : undefined}
        >
          {STATE[props.run.state]}
          <Show when={props.run.message}>. {props.run.message}</Show>
        </p>
      </Show>
      <Show when={!active() && outcome()}>{(text) => <p class="cv-state">{text()}</p>}</Show>

      <Show when={!active() && props.run.review === "open"}>
        <Proposal
          run={props.run}
          nameOf={props.nameOf}
          onHandled={() => props.surface.onProjectChanged?.()}
          onPreview={props.surface.onPreview}
        />
      </Show>

      <Show when={props.last}>
        <Offer run={props.run} title={title()} />
      </Show>
      <Show when={!active() && reply()}>
        <div class="cv-after" data-last={props.last ? "" : undefined}>
          <button type="button" class="cv-link" onClick={() => void save()}>
            {offer() === "notebook" ? "Save somewhere else…" : "Save to notebook"}
          </button>
          <Show when={props.run.mode === "ask" && !props.run.target && props.last}>
            <button
              type="button"
              class="cv-link"
              title="Nagi searches the web for this and writes what it finds out"
              disabled={looking()}
              onClick={() => void research()}
            >
              Research this
            </button>
          </Show>
          <Show when={props.run.mode === "ask" && workspace()?.path && offer() !== "plan"}>
            <button type="button" class="cv-link" onClick={build}>
              Build from this
            </button>
          </Show>
          <Show when={props.run.mode === "build" && !activeRun() && props.last}>
            <button
              type="button"
              class="cv-link"
              aria-expanded={handing()}
              onClick={() => setHanding((v) => !v)}
            >
              Hand to a helper…
            </button>
          </Show>
          <button type="button" class="cv-link" onClick={() => void copy()}>
            Copy
          </button>
        </div>
      </Show>
      <Show when={handing()}>
        <HandOver run={props.run} onDone={() => setHanding(false)} />
      </Show>
    </article>
  );
}
