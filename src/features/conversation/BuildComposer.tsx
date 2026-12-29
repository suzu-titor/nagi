import { children, createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { settings, workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { type Command, CommandPalette, Icon, movedOn, openMenu } from "../../ui";
import { Microphone } from "../dictation/Microphone";
import { stop as stopDictation } from "../dictation/session";
import { addItems, asideItems } from "./add-menu";
import { aside, bringBack, putAside } from "./aside";
import { takeIn, useGlideDown } from "./box-moves";
import type { BuildProps } from "./Composer";
import { ContextList } from "./ContextList";
import { continueList, indentListLine, markdownPieces } from "./composer-markdown";
import { HandLine } from "./HandLine";
import { handing } from "./handing";
import { MentionMenu } from "./MentionMenu";
import { MessageNotices, PasteBox } from "./MessageNotices";
import { ModelPicker } from "./ModelPicker";
import { afterEdit, namedIn, nameOf } from "./mentions";
import { createMessage, inWords } from "./message";
import { lineKey, PageLine } from "./PageLine";
import { PermissionPicker } from "./PermissionPicker";
import { PlaceStrip } from "./PlaceStrip";
import { createPage } from "./page";
import { placeNow, placeSettled, settlePlace } from "./place";
import { type Recalled, step } from "./recall";
import { Shelf } from "./Shelf";
import { SkillMenu } from "./SkillMenu";
import { SlashMenu } from "./SlashMenu";
import { namedWords } from "./skills";
import {
  activeRun,
  addContext,
  carryOn,
  chosenProvider,
  composerFocus,
  continuedRun,
  currentPlace,
  draft,
  leftOut,
  loadProviders,
  newThread,
  patchDraft,
  providers,
  putBack,
  runs,
  setAnswer,
  setNotice,
  takeFocus,
  threadId,
  undecidedRun,
} from "./state";
import { contextKey } from "./turn";
import { addFiles, addLongText, isUpload, LONG_PASTE, uploading } from "./uploads";
import {
  following,
  followUp,
  handingOver,
  othersFirst,
  queue,
  sendNow,
  setEditing,
} from "./waiting";
import "./composer.css";
import "./build-parts.css";

/** Enter, and Enter with Ctrl. */
type Way = "usual" | "other";
const TALLEST = 280;

/** The message box of Build. It can always be written in and sent from, also while a build works. */
export function BuildComposer(props: BuildProps) {
  let root!: HTMLElement;
  let frame!: HTMLDivElement;
  let box!: HTMLTextAreaElement;
  let mirror!: HTMLDivElement;
  let chooser!: HTMLInputElement;
  let sendButton: HTMLButtonElement | undefined;
  const drawer = children(() => props.drawer);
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
  let recalled: Recalled | null = null;

  const onScreen = () => root.isConnected && !root.closest("[hidden]");
  const back = () => box.focus();
  const page = createPage(() => props.pageId, onScreen);
  const { blocked, stranger, ready, starting, look, go } = createMessage({
    page,
    onTrust: () => props.onTrust(),
  });
  const building = () => draft().mode === "build";
  const written = () =>
    draft().text.trim() !== "" || (building() && draft().attachments.some(isUpload));
  const canSend = () => ready() && uploading() === 0 && !handingOver();
  /** Only what waits in this conversation itself, not what a helper asks. */
  const asked = () =>
    runs().flatMap((run) =>
      run.approvals.flatMap((q) => (q.answer === null ? [{ run, id: q.requestId }] : [])),
    )[0];

  onMount(() => {
    if (!providers()) void loadProviders().catch((e) => setNotice(inWords(e)));
  });
  createEffect(
    on(composerFocus, () => {
      if (!onScreen()) return;
      const wanted = takeFocus();
      if (!wanted) return;
      const began = performance.now();
      requestAnimationFrame(() => {
        if (movedOn(began)) return;
        back();
        setSendNext(wanted === "send" && document.activeElement === box);
      });
    }),
  );
  createEffect(() => {
    if (!sendNext() || !canSend() || activeRun()) return;
    setSendNext(false);
    sendButton?.focus();
  });
  createEffect(
    on(
      () => draft().text,
      (text) => {
        if (box.value !== text) box.value = text;
        box.style.height = "auto";
        box.style.height = `${Math.min(box.scrollHeight, TALLEST)}px`;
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

  useGlideDown(() => frame, onScreen);

  /** Stays the same when an unsent message gets its conversation, unlike `threadId`. */
  const unsent = () => {
    threadId();
    return `${workspace()?.id} ${currentPlace()}`;
  };
  const cancel = () => {
    const run = activeRun();
    if (run && canStop()) void call("agent_cancel", { runId: run.id }).catch(() => {});
  };
  /** Takes the words as the answer to what is asked, if something is. */
  const answers = async (): Promise<boolean> => {
    const text = draft().text.trim();
    if (await props.takesWords?.(text)) return true;
    const question = asked();
    if (!question || draft().attachments.length) return false;
    try {
      const { run, id } = question;
      await call("agent_respond", { runId: run.id, requestId: id, allow: false, said: text });
      setAnswer(run.id, id, "refused", text);
      return true;
    } catch {
      // Answered somewhere else meanwhile, so it is a message like any other.
      return false;
    }
  };
  let busy = false;
  const submit = async (way: Way) => {
    if (busy || !canSend()) return;
    busy = true;
    try {
      stopDictation(box, "drop");
      recalled = null;
      if (activeRun() && (await answers())) return patchDraft({ text: "" });
      if (activeRun() || othersFirst()) {
        if (await page.prepare()) await followUp(following(way === "other"));
        return;
      }
      const first = runs().length === 0 && building();
      await settlePlace();
      await go();
      // It works on its own, and the next one can be written at once.
      if (way === "other" && first && activeRun()) await newThread();
    } catch (e) {
      setNotice(inWords(e));
    } finally {
      busy = false;
      // The person may already be writing somewhere else.
      const at = document.activeElement;
      if (!at || at === document.body || root.contains(at)) back();
    }
  };

  const edit = (text: string) => {
    const now = draft();
    const attachments = afterEdit(now.text, text, now.attachments);
    patchDraft(attachments.length < now.attachments.length ? { text, attachments } : { text });
  };
  const recall = (way: "back" | "forward"): boolean => {
    const next = step(
      runs().map((r) => r.text),
      recalled,
      draft().text,
      way,
    );
    if (!next) return false;
    recalled = next;
    edit(next.text);
    const from = runs().find((r) => r.text === next.text);
    for (const item of from?.context ?? []) {
      const known = draft().attachments.some((a) => contextKey(a) === contextKey(item));
      if (!known && nameOf(item) && namedIn(next.text, [item]).length) {
        addContext(JSON.parse(JSON.stringify(item)));
      }
    }
    queueMicrotask(() => box.setSelectionRange(box.value.length, box.value.length));
    return true;
  };
  const keepForLater = () => {
    if (written() || draft().attachments.length) return void putAside();
    const [only, ...more] = aside();
    if (only && !more.length) bringBack(only.id);
    else if (only) openMenu(box, "Put aside", asideItems(back));
  };

  /** Ctrl+Shift+V puts even a long text into the box itself. */
  let plain = 0;
  const onKey = (e: KeyboardEvent) => {
    setSendNext(false);
    if (e.isComposing) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (ctrl && e.shiftKey && key === "v") plain = performance.now();
    const used = (): boolean => {
      if (key === "enter") {
        const withCtrl = settings()?.ai?.sendWith === "ctrl";
        if (withCtrl ? !ctrl : e.shiftKey && !ctrl) {
          const next = continueList(box.value, box.selectionStart, box.selectionEnd);
          if (!next) return false;
          edit(next.text);
          queueMicrotask(() => box.setSelectionRange(next.caret, next.caret));
          return true;
        }
        const [oldest] = queue.messages;
        if (!withCtrl && e.shiftKey) {
          if (oldest) void sendNow(oldest.id);
        } else void submit((withCtrl ? e.shiftKey : ctrl) ? "other" : "usual");
        return true;
      }
      if (key === "tab" && !ctrl && !e.altKey) {
        const next = indentListLine(box.value, box.selectionStart, box.selectionEnd, e.shiftKey);
        if (!next) return false;
        edit(next.text);
        queueMicrotask(() => box.setSelectionRange(next.caret, next.caret));
        return true;
      }
      if (key === "arrowup" && e.altKey) {
        const last = queue.messages.at(-1);
        if (last) setEditing(last.id);
        return !!last;
      }
      if (key === "s" && ctrl && !e.shiftKey && !e.altKey) {
        keepForLater();
        return true;
      }
      if (ctrl || e.altKey || e.shiftKey) return false;
      if (key === "arrowup") return recall("back");
      if (key === "arrowdown") return recall("forward");
      if (key === "escape" && !written() && activeRun()) {
        cancel();
        return true;
      }
      return false;
    };
    if (!used()) return;
    e.preventDefault();
    e.stopPropagation();
  };
  const onPaste = (e: ClipboardEvent) => {
    const text = e.clipboardData?.getData("text/plain") ?? "";
    const files = [...(e.clipboardData?.files ?? [])];
    // A copied table comes as words and as a picture of them.
    if (files.length && !text) void addFiles(files);
    else if (text.length >= LONG_PASTE && performance.now() - plain > 1000) void addLongText(text);
    else return;
    e.preventDefault();
  };

  onMount(() => onCleanup(takeIn({ root, onScreen, back, over: setOver })));

  const add = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(
      e.currentTarget,
      "Add to this message",
      addItems({
        ...{ pageId: props.pageId, pick: setPicking, done: back, exact: exact() },
        pickFiles: () => chooser.click(),
        showExact: () => setExact((v) => !v),
      }),
    );
  const hint = () => {
    if (props.hasQuestion) return "Choose an option above";
    if (asked()) return "Say what to do instead, or answer above";
    if (activeRun()) {
      return following() === "queue" ? "Write what comes next" : "Say something while it works";
    }
    return building()
      ? "Describe the change. @ for files, $ for skills, / for commands"
      : "Ask a question";
  };
  /** What Send does while something works. */
  const later = () => {
    const other = settings()?.ai?.sendWith === "ctrl" ? "Ctrl+Shift+Enter" : "Ctrl+Enter";
    return following() === "queue"
      ? `Send when the build is done. ${other} says it while the build works.`
      : `Say it while the build works. ${other} sends it when the build is done.`;
  };
  const named = () => new Set(namedIn(draft().text, draft().attachments).map((s) => s.key));

  return (
    <section
      ref={root}
      class="cv-composer bc"
      aria-label="Write a message"
      data-over={over() ? "" : undefined}
    >
      <MessageNotices blocked={blocked()} stranger={stranger()} onPaste={() => setPasting(true)} />
      <Show when={pasting()}>
        <PasteBox
          onDone={() => {
            setPasting(false);
            back();
          }}
        />
      </Show>
      <HandLine onDone={back} onLook={() => void look()} />
      <PageLine
        page={page}
        open={open() !== null && open() === lineKey(page)}
        onOpen={() => toggle(lineKey(page))}
        onPaste={() => setPasting(true)}
        onDone={back}
        onSend={() => {
          page.leaveOut();
          void submit("usual");
        }}
      />
      <Show when={drawer()}>
        <div class="bc-drawer">{drawer()}</div>
      </Show>
      <div class="bc-frame" ref={frame}>
        <SlashMenu box={() => box} drawer />
        <MentionMenu box={() => box} />
        <SkillMenu box={() => box} />
        <div class="cv-box bc-box">
          <Shelf />
          <ContextList
            draftOnly={!!handing() || !exact()}
            provider={chosenProvider()}
            onOpenUrl={props.onOpenUrl}
            exact={!handing() && exact()}
            above={lineKey(page)}
            without={(item) => isUpload(item) || named().has(contextKey(item))}
            open={open()}
            onToggle={toggle}
          />
          <div class="bc-text">
            <div ref={mirror} class="bc-mirror" aria-hidden="true">
              <For
                each={markdownPieces(draft().text, draft().attachments, namedWords(draft().text))}
              >
                {(piece) => (
                  <span
                    data-named={piece.kind === "named" ? "" : undefined}
                    data-md={
                      piece.kind !== "plain" && piece.kind !== "named" ? piece.kind : undefined
                    }
                  >
                    {piece.text}
                  </span>
                )}
              </For>
            </div>
            <textarea
              ref={box}
              rows={1}
              aria-label={building() ? "What should change?" : "Ask a question"}
              placeholder={hint()}
              readOnly={page.sending() || starting()}
              onInput={(e) => edit(e.currentTarget.value)}
              onScroll={() => {
                mirror.scrollTop = box.scrollTop;
              }}
              onBlur={() => setSendNext(false)}
              onKeyDown={onKey}
              onPaste={onPaste}
            />
          </div>
          <div class="bc-bar">
            <button
              type="button"
              class="bc-tool"
              aria-label="Add to this message"
              aria-haspopup="menu"
              onClick={add}
            >
              <Icon name="clip" />
            </button>
            <Show when={!building()}>
              <button
                type="button"
                class="bc-asks"
                aria-label="Only asks. Press to build again"
                onClick={() => {
                  patchDraft({ mode: "build" });
                  back();
                }}
              >
                Only asks
                <Icon name="close" size={12} />
              </button>
            </Show>
            <Show when={building() && placeSettled()}>
              <PermissionPicker onDone={back} />
            </Show>
            <span class="bc-gap" />
            <ModelPicker onDone={back} />
            <Microphone box={() => box} message={unsent} />
            <Show when={activeRun()}>
              <button
                type="button"
                class="bc-round"
                data-stop=""
                aria-label="Stop"
                title="Stop"
                disabled={!canStop()}
                onClick={cancel}
              >
                <Icon name="stop" size={14} />
              </button>
            </Show>
            <Show when={!activeRun() || written()}>
              <button
                ref={sendButton}
                type="button"
                class="bc-round"
                aria-label="Send"
                title={activeRun() ? later() : undefined}
                disabled={!canSend()}
                onClick={() => void submit("usual")}
              >
                <Icon name={activeRun() ? "after" : "send"} />
              </button>
            </Show>
          </div>
          <Show when={over()}>
            <p class="bc-drop">Drop to add it to this message</p>
          </Show>
        </div>
      </div>
      <Show when={building() && workspace()?.path && !placeSettled()}>
        <PlaceStrip onDone={back} />
      </Show>
      <Show when={leftOut().length > 0 || (building() && undecidedRun())}>
        <div class="cv-terms">
          <Show when={building() && placeNow().kind === "copy" && undecidedRun()}>
            <span>
              {continuedRun()
                ? "Carries on from the changes that wait for your decision."
                : "Starts from the project, without the changes that wait for your decision."}{" "}
              <button type="button" class="cv-link" onClick={() => carryOn(!continuedRun())}>
                {continuedRun() ? "Start from the project instead" : "Carry on from them instead"}
              </button>
            </span>
          </Show>
          <Show when={leftOut().length > 0}>
            <span>
              {leftOut().length} left out.{" "}
              <button type="button" class="cv-link" onClick={putBack}>
                Put back
              </button>
            </span>
          </Show>
        </div>
      </Show>
      <input
        ref={chooser}
        type="file"
        multiple
        hidden
        aria-label="Pictures and files"
        onChange={(e) => {
          const files = [...(e.currentTarget.files ?? [])];
          // The same file can be chosen again.
          e.currentTarget.value = "";
          void addFiles(files);
          back();
        }}
      />
      <CommandPalette
        open={picking() !== null}
        commands={picking() ?? []}
        label="Choose what to add"
        onClose={() => setPicking(null)}
      />
    </section>
  );
}
