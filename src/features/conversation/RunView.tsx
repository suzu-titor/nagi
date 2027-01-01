import { createResource, createSignal, For, Show } from "solid-js";
import { unwrap } from "solid-js/store";
import { session, workspace } from "../../lib/app-state";
import type { AgentRun } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { Button, Dialog, Icon, IconButton, type IconName, showToast } from "../../ui";
import type { ConversationProps } from "./Conversation";
import { briefFrom, toNote } from "./citations";
import { HandOver, type Helper, HelperList } from "./Helpers";
import { LimitBanner, parseLimitReset } from "./LimitBanner";
import { LookedUp } from "./LookedUp";
import { answersLookup, lookupIn, maybeLookup } from "./lookup-words";
import { Offer, offered } from "./Offer";
import { Proposal } from "./Proposal";
import { Reply } from "./Reply";
import { clockTime } from "./rows";
import {
  activeRun,
  focusComposer,
  forkThread,
  patchDraft,
  prepareBuild,
  rewindThread,
} from "./state";
import { isActive, isSource, replyText } from "./turn";
import { isUpload, pictureOf } from "./uploads";
import { files, firstLine, REVIEW, STATE } from "./words";

const FOLD_CHARS = 420;
const FOLD_LINES = 7;

const errorText = (e: unknown, fallback: string) => (e instanceof AppError ? e.message : fallback);

/** Something to do with a reply: its words, or in Build only its mark. */
function Act(props: {
  build?: boolean;
  icon: IconName;
  label: string;
  title?: string;
  disabled?: boolean;
  expanded?: boolean;
  onClick: () => void;
}) {
  return (
    <Show
      when={props.build}
      fallback={
        <button
          type="button"
          class="cv-link"
          title={props.title}
          disabled={props.disabled}
          aria-expanded={props.expanded}
          onClick={props.onClick}
        >
          {props.label}
        </button>
      }
    >
      <IconButton
        icon={props.icon}
        label={props.label}
        size={14}
        disabled={props.disabled}
        aria-expanded={props.expanded}
        onClick={props.onClick}
      />
    </Show>
  );
}

/** A message, what came back, and what can be done with it. */
export function RunView(props: {
  run: AgentRun;
  helpers: Helper[];
  nameOf: (runId: string) => string;
  surface: ConversationProps;
  last: boolean;
  /** The messages right before and after this one. */
  before?: AgentRun;
  next?: AgentRun;
  build?: boolean;
  onOpenFile?: (path: string, line: number | null) => void;
  onOpenDiff?: (runId: string) => void;
}) {
  const [sent, setSent] = createSignal(false);
  const [handing, setHanding] = createSignal(false);
  const [mineOpen, setMineOpen] = createSignal(false);
  const [changedOpen, setChangedOpen] = createSignal(false);
  const [rewinding, setRewinding] = createSignal(false);
  const [busy, setBusy] = createSignal(false);

  const active = () => isActive(props.run.state);
  /** Set when it was still going as it came on screen, so what arrives is shown arriving. */
  const live = isActive(props.run.state);
  /** It asks for something from the web in place of an answer. */
  const looksUp = () =>
    (active() && maybeLookup(props.run)) ||
    (["done", "running"].includes(props.run.state) && lookupIn(props.run) !== null);
  const again = () => answersLookup(props.run, props.before);
  const answer = () =>
    props.next && answersLookup(props.next, props.run) ? props.next : undefined;
  const reply = () => (looksUp() ? "" : replyText(props.run));
  const uploads = () => props.run.context.filter(isUpload);
  const uploadNames = () =>
    uploads()
      .map((u) => u.title)
      .join(", ");
  const longMine = () =>
    props.build &&
    (props.run.text.length > FOLD_CHARS || props.run.text.split("\n").length > FOLD_LINES);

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
    try {
      await navigator.clipboard.writeText(reply());
      showToast("Copied");
    } catch {
      showToast("Couldn't copy. Select the text and press Ctrl+C.", { error: true });
    }
  };
  const build = () => {
    const brief = briefFrom(props.run);
    if (session.layout === "build") {
      // Here it is the next request of this very conversation.
      prepareBuild([brief]);
      return props.surface.onBuild();
    }
    void import("../handoff/start").then((s) => s.buildFrom([brief]));
  };
  const [looking, setLooking] = createSignal(false);
  const research = async () => {
    setLooking(true);
    const { researchThis } = await import("../handoff/start");
    await researchThis(props.run).finally(() => setLooking(false));
  };

  /** Whether the files can go back to before this message. In Nagi's copy they were never here. */
  const hasCheckpoint = () =>
    props.run.build?.checkpoint === true && props.run.build.place?.kind !== "copy";

  const confirmRewind = async (revertFiles: boolean) => {
    if (busy()) return;
    setBusy(true);
    try {
      await rewindThread(props.run.id, revertFiles);
      setRewinding(false);
      if (revertFiles) props.surface.onProjectChanged?.();
      showToast(revertFiles ? "Reverted files and restored message" : "Restored message to edit");
    } catch (e) {
      showToast(errorText(e, "Couldn't rewind this conversation."), { error: true });
    } finally {
      setBusy(false);
    }
  };

  const fork = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      await forkThread(props.run.id);
      showToast("Forked conversation");
    } catch (e) {
      showToast(errorText(e, "Couldn't fork this conversation."), { error: true });
    } finally {
      setBusy(false);
    }
  };

  const retry = () => {
    patchDraft({ text: props.run.text, attachments: structuredClone(unwrap(props.run.context)) });
    focusComposer();
  };

  const changed = () => {
    if (!props.build || active() || props.run.review === "open") return [];
    // What came of a copy is said in words below. There is no folder left to look at.
    if (props.run.build?.place?.kind === "copy") return [];
    return props.run.build?.changed ?? [];
  };
  const totals = () =>
    changed().reduce(
      (acc, f) => ({ added: acc.added + f.added, removed: acc.removed + f.removed }),
      { added: 0, removed: 0 },
    );

  /** What stands above these already, larger. */
  const offer = () => (props.last ? offered(props.run) : null);
  const outcome = () => {
    const { review, acceptedPaths, mode, state } = props.run;
    if (mode === "ask" || review === "open") return null;
    if (changed().length > 0) return null;
    if (review === "accepted" && acceptedPaths.length) {
      return `Added ${files(acceptedPaths.length)} to your project`;
    }
    return REVIEW[review] ?? (state === "done" && !props.build ? "No files were changed" : null);
  };

  const showLegacyState = () => {
    if (looksUp()) return false;
    if (!props.build) return active() || props.run.state !== "done" || Boolean(props.run.message);
    return !active() && (props.run.state !== "done" || Boolean(props.run.message));
  };

  return (
    <article
      class="cv-run"
      data-run-id={props.run.id}
      data-mode={props.run.mode}
      data-live={live ? "" : undefined}
      data-again={again() ? "" : undefined}
    >
      <div
        class="cv-mine"
        hidden={again()}
        data-folded={longMine() && !mineOpen() ? "" : undefined}
      >
        <Show when={props.build && uploads().length > 0}>
          <div class="wk-mine-uploads">
            <For each={uploads()}>
              {(item) => (
                <Show
                  when={item.kind === "image" && pictureOf(item.id)}
                  fallback={
                    <span class="wk-mine-file">
                      <Icon name="file" size={13} />
                      <span>{item.title}</span>
                    </span>
                  }
                >
                  {(src) => (
                    <img class="wk-mine-img" src={src()} alt={item.title} title={item.title} />
                  )}
                </Show>
              )}
            </For>
          </div>
        </Show>
        <Show when={props.run.text.trim() || !uploads().length}>
          <p>
            <span class="cv-mine-text">{props.run.text || uploadNames()}</span>
          </p>
        </Show>
        <div class="cv-mine-acts">
          <Show when={longMine()}>
            <button
              type="button"
              class="cv-link"
              aria-expanded={mineOpen()}
              onClick={() => setMineOpen((v) => !v)}
            >
              {mineOpen() ? "Show less" : "Show more"}
            </button>
          </Show>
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
          <Show when={props.build && !activeRun()}>
            <button
              type="button"
              class="cv-link wk-mine-edit"
              title="Go back to before this message and edit it"
              onClick={() => setRewinding(true)}
            >
              Edit from here
            </button>
          </Show>
        </div>
      </div>
      <Show when={sent()}>
        <div class="cv-detail">
          <pre>{prompt.error ? "What was sent could not be loaded." : prompt()}</pre>
        </div>
      </Show>

      <Show
        when={!looksUp()}
        fallback={
          <LookedUp run={props.run} answer={answer()} onOpenUrl={props.surface.onOpenUrl} />
        }
      >
        <Reply
          run={props.run}
          onOpenUrl={props.surface.onOpenUrl}
          build={props.build}
          onOpenFile={props.onOpenFile}
          onOpenDiff={props.onOpenDiff}
        />
      </Show>

      <Show when={props.helpers.length > 0}>
        <HelperList
          title={props.helpers.length === 1 ? "1 helper" : `${props.helpers.length} helpers`}
          helpers={props.helpers}
          nameOf={props.nameOf}
          surface={props.surface}
          build={props.build}
          onOpenFile={props.onOpenFile}
          onOpenDiff={props.onOpenDiff}
        />
      </Show>

      <Show when={showLegacyState()}>
        <Show
          when={
            props.build &&
            (props.run.state === "failed" ||
              props.run.state === "interrupted" ||
              props.run.state === "cancelled")
          }
          fallback={
            <p
              class="cv-state"
              role="status"
              data-turning={props.run.state === "running" ? "" : undefined}
            >
              {STATE[props.run.state]}
              <Show when={props.run.message}>. {props.run.message}</Show>
              <Show
                when={props.run.state !== "running" && props.run.state !== "queued" && !activeRun()}
              >
                {" "}
                <Button kind="quiet" onClick={retry}>
                  Retry
                </Button>
              </Show>
            </p>
          }
        >
          <Show
            when={parseLimitReset(props.run.message).isLimit}
            fallback={
              <div class="wk-error" role="status" data-state={props.run.state}>
                <Icon name="alert" size={15} />
                <span class="wk-error-text">
                  {STATE[props.run.state]}
                  <Show when={props.run.message}>. {props.run.message}</Show>
                </span>
                <Show when={!activeRun()}>
                  <Button kind="quiet" onClick={retry}>
                    Retry
                  </Button>
                </Show>
              </div>
            }
          >
            <LimitBanner run={props.run} onRetry={retry} />
          </Show>
        </Show>
      </Show>
      <Show when={!active() && outcome()}>{(text) => <p class="cv-state">{text()}</p>}</Show>

      <Show when={changed().length > 0}>
        <section class="wk-changed" aria-label="Changed files">
          <div class="wk-changed-bar">
            <button
              type="button"
              class="wk-changed-toggle"
              aria-expanded={changedOpen()}
              onClick={() => setChangedOpen((v) => !v)}
            >
              <Icon name="changes" size={15} />
              <span>Changed {files(changed().length)}</span>
              <span class="wk-added">+{totals().added}</span>
              <span class="wk-removed">-{totals().removed}</span>
              <Icon name={changedOpen() ? "down" : "right"} size={12} />
            </button>
            <div class="wk-changed-acts">
              <Button kind="quiet" onClick={() => props.onOpenDiff?.(props.run.id)}>
                Review
              </Button>
              <Show when={hasCheckpoint() && !activeRun()}>
                <Button kind="quiet" onClick={() => setRewinding(true)}>
                  Undo
                </Button>
              </Show>
            </div>
          </div>
          <Show when={changedOpen()}>
            <ul class="wk-step-files wk-changed-files">
              <For each={changed()}>
                {(f) => (
                  <li>
                    <button
                      type="button"
                      class="wk-file-btn"
                      onClick={() => props.onOpenFile?.(f.path, null)}
                    >
                      {f.path}
                    </button>
                    <span class="wk-file-counts">
                      <Show when={f.added > 0}>
                        <span class="wk-added">+{f.added}</span>
                      </Show>
                      <Show when={f.removed > 0}>
                        <span class="wk-removed">-{f.removed}</span>
                      </Show>
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </section>
      </Show>

      <Show when={!active() && props.run.review === "open"}>
        <Proposal
          run={props.run}
          nameOf={props.nameOf}
          onHandled={() => props.surface.onProjectChanged?.()}
          onPreview={props.surface.onPreview}
        />
      </Show>

      <Show when={props.last && !looksUp()}>
        <Offer run={props.run} title={title()} />
      </Show>
      <Show when={!active() && (reply() || props.build)}>
        <div class="cv-after" data-last={props.last ? "" : undefined}>
          <Show when={reply()}>
            <Act build={props.build} icon="copy" label="Copy" onClick={() => void copy()} />
          </Show>
          <Show when={props.build}>
            <Act
              build
              icon="fork"
              label="Fork from here"
              disabled={busy()}
              onClick={() => void fork()}
            />
          </Show>
          <Show when={props.build && !activeRun()}>
            <Act build icon="edit" label="Edit from here" onClick={() => setRewinding(true)} />
          </Show>
          <Show when={reply()}>
            <Act
              build={props.build}
              icon="notebook"
              label={offer() === "notebook" ? "Save somewhere else…" : "Save to notebook"}
              onClick={() => void save()}
            />
          </Show>
          <Show when={props.run.mode === "ask" && !props.run.target && props.last && reply()}>
            <Act
              build={props.build}
              icon="research"
              label="Research this"
              title="Nagi searches the web for this and writes what it finds out"
              disabled={looking()}
              onClick={() => void research()}
            />
          </Show>
          <Show
            when={props.run.mode === "ask" && workspace()?.path && offer() !== "plan" && reply()}
          >
            <Act build={props.build} icon="build" label="Build from this" onClick={build} />
          </Show>
          <Show when={props.run.mode === "build" && !activeRun() && props.last}>
            <Act
              build={props.build}
              icon="bot"
              label="Hand to a helper…"
              expanded={handing()}
              onClick={() => setHanding((v) => !v)}
            />
          </Show>
          <Show when={props.build && props.run.endedAt}>
            {(at) => <time class="wk-after-time">{clockTime(at())}</time>}
          </Show>
        </div>
      </Show>
      <Show when={handing()}>
        <HandOver run={props.run} onDone={() => setHanding(false)} />
      </Show>

      <Show when={rewinding()}>
        <Dialog open title="Edit from this message" onClose={() => !busy() && setRewinding(false)}>
          <p class="wk-dialog-copy">
            This message and everything after it will be removed, and its text will return to the
            message box.
            <Show when={hasCheckpoint()}>
              {" "}
              Should the project files go back to how they were before this message?
            </Show>
          </p>
          <div class="cv-actions">
            <Show when={hasCheckpoint()}>
              <Button kind="primary" disabled={busy()} onClick={() => void confirmRewind(true)}>
                Revert files and edit
              </Button>
            </Show>
            <Button
              kind={hasCheckpoint() ? "plain" : "primary"}
              disabled={busy()}
              onClick={() => void confirmRewind(false)}
            >
              {hasCheckpoint() ? "Keep files and edit" : "Edit from here"}
            </Button>
            <Button kind="quiet" disabled={busy()} onClick={() => setRewinding(false)}>
              Cancel
            </Button>
          </div>
        </Dialog>
      </Show>
    </article>
  );
}
