import {
  createEffect,
  createSignal,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { session, workspace } from "../../lib/app-state";
import type { ContextAttachment } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { type Command, CommandPalette, Icon, movedOn, openMenu, Segmented } from "../../ui";
import { Microphone } from "../dictation/Microphone";
import { stop as stopDictation } from "../dictation/session";
import {
  hasAttachmentDrag,
  notebookToAttachment,
  readDroppedAttachment,
  readDroppedNotebook,
  readDroppedSource,
} from "./attachments";
import { BuildComposer } from "./BuildComposer";
import { ContextList } from "./ContextList";
import { HandLine } from "./HandLine";
import { builder, handing } from "./handing";
import { MessageNotices, PasteBox } from "./MessageNotices";
import { createMessage, inWords } from "./message";
import { lineKey, PageLine } from "./PageLine";
import { PermissionPicker } from "./PermissionPicker";
import { createPage } from "./page";
import { BuildOptions, ProviderPicker } from "./SendOptions";
import { SlashMenu } from "./SlashMenu";
import { sourceItems } from "./sources-to-add";
import {
  activeRun,
  addCapture,
  addContext,
  chosenProvider,
  composerFocus,
  currentPlace,
  draft,
  leftOut,
  loadProviders,
  patchDraft,
  providers,
  putBack,
  setNotice,
  takeFocus,
  threadId,
  turn,
} from "./state";
import { stopRun } from "./stop";

const MODES = [
  { value: "ask", label: "Ask" },
  { value: "build", label: "Build" },
] as const;

export interface ComposerProps {
  compact: boolean;
  /** The page beside the conversation, if there is one. */
  pageId: string | null;
  onOpenUrl: (url: string) => void;
  onTrust: () => void;
}

export interface BuildProps extends ComposerProps {
  /** Stands on the box, above the text, for questions of the agent. */
  drawer?: JSX.Element;
  /** True while a question drawer is waiting above the box. */
  hasQuestion?: boolean;
  /** Asked first, for words that answer the question in the drawer. */
  takesWords?: (text: string) => boolean | Promise<boolean>;
}

/** Build has a message box of its own. A box stays in the place it was made for. */
export function Composer(props: BuildProps) {
  return untrack(() => session.layout) === "build" ? (
    <BuildComposer {...props} />
  ) : (
    <PlainComposer {...props} />
  );
}

function PlainComposer(props: ComposerProps) {
  let root!: HTMLElement;
  let box!: HTMLTextAreaElement;
  let sendButton: HTMLButtonElement | undefined;
  /** Send gets the keyboard as soon as it can be pressed, unless the person does something first. */
  const [sendNext, setSendNext] = createSignal(false);
  const [over, setOver] = createSignal(false);
  const [exact, setExact] = createSignal(false);
  /** The item whose exact text is shown. */
  const [open, setOpen] = createSignal<string | null>(null);
  const toggle = (key: string | null) => setOpen((now) => (now === key ? null : key));
  const [pasting, setPasting] = createSignal(false);
  const [picking, setPicking] = createSignal<Command[] | null>(null);
  /** Stop takes Send's place, so the second half of a double click must not press it. */
  const [canStop, setCanStop] = createSignal(false);

  const page = createPage(
    () => props.pageId,
    () => root.isConnected && !root.closest("[hidden]"),
  );

  onMount(() => {
    if (!providers()) void loadProviders().catch((e) => setNotice(inWords(e)));
  });
  createEffect(
    on(composerFocus, () => {
      if (!root.isConnected || root.closest("[hidden]")) return;
      const wanted = takeFocus();
      if (!wanted) return;
      const began = performance.now();
      requestAnimationFrame(() => {
        if (movedOn(began)) return;
        box.focus();
        setSendNext(wanted === "send" && document.activeElement === box);
      });
    }),
  );
  const grow = () => {
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight + 2, 260)}px`;
  };
  createEffect(
    on(
      () => draft().text,
      (text) => {
        if (box.value !== text) box.value = text;
        grow();
      },
    ),
  );

  createEffect(
    on(
      () => activeRun()?.id,
      (id) => {
        setCanStop(false);
        if (!id) return;
        const wait = setTimeout(() => setCanStop(true), 500);
        onCleanup(() => clearTimeout(wait));
      },
    ),
  );

  /** Stays the same when an unsent message gets its conversation, unlike `threadId`. */
  const unsent = () => {
    threadId();
    return `${workspace()?.id} ${currentPlace()}`;
  };
  const building = () => draft().mode === "build";
  const { blocked, stranger, ready, starting, look, go } = createMessage({
    page,
    onTrust: () => props.onTrust(),
  });

  createEffect(() => {
    if (!sendNext() || !ready() || activeRun()) return;
    setSendNext(false);
    sendButton?.focus();
  });

  const submit = async () => {
    if (!ready() || activeRun()) return;
    stopDictation(box, "drop");
    await go();
    // The person may already be writing somewhere else.
    const at = document.activeElement;
    if (!at || at === document.body || root.contains(at)) box.focus();
  };

  const add = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(e.currentTarget, "Add to this message", [
      ...sourceItems({ pageId: props.pageId, pick: setPicking, done: () => box.focus() }),
      { label: "Paste text…", icon: "edit", onSelect: () => setPasting(true) },
    ]);

  return (
    <section
      ref={root}
      class="cv-composer"
      aria-label="Write a message"
      data-over={over() ? "" : undefined}
      onDragOver={(e) => {
        if (!hasAttachmentDrag(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!hasAttachmentDrag(e)) return;
        e.preventDefault();
        setOver(false);
        const dropped: ContextAttachment | null = readDroppedAttachment(e);
        if (dropped) {
          addContext(dropped);
          return;
        }
        const bookRef = readDroppedNotebook(e);
        if (bookRef) {
          void call("note_list", {
            workspaceId: bookRef.workspaceId,
            notebookId: bookRef.notebookId,
          })
            .then((notes) => {
              const { attachment, omitted } = notebookToAttachment(
                { id: bookRef.notebookId, title: bookRef.title },
                notes,
              );
              addContext(attachment);
              if (omitted > 0) {
                setNotice(
                  `${omitted} ${omitted === 1 ? "page was" : "pages were"} left out of “${bookRef.title}” to fit.`,
                );
              }
            })
            .catch((cause) => setNotice(inWords(cause)));
          return;
        }
        const sourceRef = readDroppedSource(e);
        if (sourceRef) {
          void Promise.all([
            call("research_source_list", {
              workspaceId: sourceRef.workspaceId,
              researchId: null,
            }),
            call("research_source_text", {
              workspaceId: sourceRef.workspaceId,
              id: sourceRef.sourceId,
              opened: false,
            }),
          ])
            .then(([list, blocks]) => {
              const found = list.find((s) => s.id === sourceRef.sourceId);
              if (!blocks.length) {
                setNotice(`“${sourceRef.title}” has no kept text yet.`);
                return;
              }
              addCapture({
                id: sourceRef.sourceId,
                tabId: "",
                scope: found?.kind === "selection" ? "selection" : "page",
                source: {
                  url: found?.url ?? `nagi:source/${sourceRef.sourceId}`,
                  title: found?.title ?? sourceRef.title,
                  capturedAt: found?.capturedAt ?? Date.now(),
                },
                blocks,
                characters: blocks.reduce((n, b) => n + b.text.length, 0),
                omitted: found?.omitted ?? { truncated: false, frames: 0, fields: 0 },
              });
            })
            .catch((cause) => setNotice(inWords(cause)));
        }
      }}
    >
      <MessageNotices blocked={blocked()} stranger={stranger()} onPaste={() => setPasting(true)} />
      <Show when={pasting()}>
        <PasteBox
          onDone={() => {
            setPasting(false);
            box.focus();
          }}
        />
      </Show>
      <HandLine onDone={() => box.focus()} onLook={() => void look()} />
      <PageLine
        page={page}
        open={open() !== null && open() === lineKey(page)}
        onOpen={() => toggle(lineKey(page))}
        onPaste={() => setPasting(true)}
        onDone={() => box.focus()}
        onSend={() => {
          page.leaveOut();
          void submit();
        }}
      />
      <div class="cv-box">
        <ContextList
          draftOnly={!!handing()}
          provider={handing()?.kind === "build" ? builder() : chosenProvider()}
          onOpenUrl={props.onOpenUrl}
          exact={!handing() && exact()}
          above={lineKey(page)}
          open={open()}
          onToggle={toggle}
        />
        <textarea
          ref={box}
          rows={props.compact ? 2 : 3}
          aria-label={building() ? "What should change?" : "Ask a question"}
          placeholder={building() ? "Describe what to build or change" : "Ask a question"}
          readOnly={page.sending() || starting()}
          onInput={(e) => patchDraft({ text: e.currentTarget.value })}
          onBlur={() => setSendNext(false)}
          onKeyDown={(e) => {
            setSendNext(false);
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <SlashMenu box={() => box} />
        <div class="cv-bar">
          <button
            type="button"
            class="cv-add"
            aria-label="Add to this message"
            aria-haspopup="menu"
            onClick={add}
          >
            <Icon name="plus" />
            <span class="cv-wide">Add</span>
          </button>
          <Segmented
            look="text"
            label="What this message does"
            value={draft().mode}
            options={[...MODES]}
            onChange={(mode) => patchDraft({ mode })}
          />
          <ProviderPicker />
          <PermissionPicker />
          <div class="cv-end">
            <Microphone box={() => box} message={unsent} />
            <Show
              when={activeRun()}
              fallback={
                <button
                  ref={sendButton}
                  type="button"
                  class="bc-round"
                  aria-label="Send"
                  title="Send"
                  disabled={!ready()}
                  onClick={() => void submit()}
                >
                  <Icon name="send" />
                </button>
              }
            >
              {(run) => (
                <button
                  type="button"
                  class="bc-round"
                  data-stop=""
                  aria-label="Stop"
                  title="Stop"
                  disabled={!canStop()}
                  onClick={() => stopRun(run().id)}
                >
                  <Icon name="stop" size={14} />
                </button>
              )}
            </Show>
          </div>
        </div>
      </div>
      <div class="cv-terms">
        <Show when={building()}>
          <BuildOptions />
        </Show>
        <Show when={leftOut().length > 0}>
          <span>
            {leftOut().length} left out.{" "}
            <button type="button" class="cv-link" onClick={putBack}>
              Put back
            </button>
          </span>
        </Show>
        <Show
          when={
            !handing() && (draft().text.trim() || turn().context.length + turn().earlier.length > 0)
          }
        >
          <button
            type="button"
            class="cv-link cv-exact"
            aria-expanded={exact()}
            onClick={() => setExact((v) => !v)}
          >
            {exact() ? "Hide what will be sent" : "Show exactly what will be sent"}
          </button>
        </Show>
      </div>
      <CommandPalette
        open={picking() !== null}
        commands={picking() ?? []}
        label="Choose what to add"
        onClose={() => setPicking(null)}
      />
    </section>
  );
}
