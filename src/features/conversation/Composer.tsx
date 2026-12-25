import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { tabs, workspace } from "../../lib/app-state";
import type { AgentProvider, ContextAttachment, Note } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { Button, type Command, CommandPalette, Icon, openMenu, Segmented } from "../../ui";
import { hasAttachmentDrag, noteToAttachment, readDroppedAttachment } from "./attachments";
import { ContextList } from "./ContextList";
import { readPage } from "./read";
import {
  activeRun,
  addContext,
  carryOn,
  chosenProvider,
  composerFocus,
  continuedRun,
  draft,
  leftOut,
  loadProviders,
  newRecipient,
  notice,
  patchDraft,
  providers,
  putBack,
  removeContext,
  runs,
  send,
  sending,
  setNotice,
  share,
  takeFocus,
  turn,
  undecidedRun,
  unready,
} from "./state";
import { contextKey, isActive } from "./turn";

const MODES = [
  { value: "ask", label: "Ask" },
  { value: "build", label: "Build" },
] as const;

const message = (e: unknown) =>
  e instanceof AppError ? e.message : "That didn't work. Try again.";

/** Where a message goes, in words. */
const destination = (p: AgentProvider, model: string | null) => {
  const name = p.models.find((m) => m.id === model)?.name;
  return name ? `${p.name}, ${name}` : p.name;
};

function PasteBox(props: { onDone: () => void }) {
  const [text, setText] = createSignal("");
  let box!: HTMLTextAreaElement;
  onMount(() => box.focus());
  const add = () => {
    const content = text().trim();
    if (!content) return;
    const item = { kind: "note", id: crypto.randomUUID(), title: "Pasted text" } as const;
    // Without room for it, the text stays here and the reason shows above.
    if (addContext({ ...item, content, sources: [] })) props.onDone();
  };
  return (
    <div class="cv-paste">
      <textarea
        ref={box}
        class="ui-field"
        rows={4}
        aria-label="Text to add"
        placeholder="Paste text from a PDF, a video transcript or anywhere else"
        value={text()}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          props.onDone();
        }}
      />
      <div class="cv-actions">
        <Button disabled={!text().trim()} onClick={add}>
          Add text
        </Button>
        <Button kind="quiet" onClick={() => props.onDone()}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function Composer(props: {
  compact: boolean;
  /** The page beside the conversation, if there is one. */
  pageId: string | null;
  onOpenUrl: (url: string) => void;
  onTrust: () => void;
}) {
  let root!: HTMLElement;
  let box!: HTMLTextAreaElement;
  let sendButton: HTMLButtonElement | undefined;
  /** Send gets the keyboard as soon as it can be pressed, unless the person does something first. */
  const [sendNext, setSendNext] = createSignal(false);
  const [over, setOver] = createSignal(false);
  const [exact, setExact] = createSignal(false);
  const [pasting, setPasting] = createSignal(false);
  const [picking, setPicking] = createSignal<Command[] | null>(null);
  /** Stop takes Send's place, so the second half of a double click must not press it. */
  const [canStop, setCanStop] = createSignal(false);

  onMount(() => {
    if (!providers()) void loadProviders().catch((e) => setNotice(message(e)));
  });
  createEffect(
    on(composerFocus, () => {
      if (!root.isConnected || root.closest("[hidden]")) return;
      const wanted = takeFocus();
      if (!wanted) return;
      requestAnimationFrame(() => {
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

  const building = () => draft().mode === "build";
  const using = chosenProvider;
  /** Why Send is off, when the reason is not simply an empty box. */
  const blocked = (): { text: string; action?: { label: string; run: () => void } } | null => {
    const all = providers();
    if (!all) return null;
    const here = workspace();
    if (building() && !here?.path) {
      return { text: "Building needs a project folder. Open one, or ask a question instead." };
    }
    if (building() && !here?.trusted) {
      return {
        text: `Building can run code from ${here?.name}. Trust the project first.`,
        action: { label: "Review and trust…", run: props.onTrust },
      };
    }
    const p = using();
    if (!p) {
      return {
        text: unready(draft().mode),
        action: { label: "Check again", run: () => void loadProviders().catch(() => {}) },
      };
    }
    if (!p.available) return { text: p.reason ?? `${p.name} is not ready.` };
    if (!building() && p.readingReason) return { text: p.readingReason };
    return turn().problem ? { text: turn().problem as string } : null;
  };
  const ready = () =>
    !!using() && !blocked() && !newRecipient() && draft().text.trim() !== "" && !sending();

  createEffect(() => {
    if (!sendNext() || !ready() || activeRun()) return;
    setSendNext(false);
    sendButton?.focus();
  });

  const submit = () => {
    if (!ready() || activeRun()) return;
    void send().then(() => {
      // The person may already be writing somewhere else.
      const at = document.activeElement;
      if (!at || at === document.body || root.contains(at)) box.focus();
    });
  };

  /** Everything from before, not only what fits now: the rest would move up. */
  const leaveEarlier = () => {
    const done = runs().filter((r) => !isActive(r.state));
    removeContext(
      ...done.flatMap((r) => [r.id, ...r.context.map(contextKey)]),
      ...turn().reports.map(contextKey),
    );
  };

  const chooseNote = async () => {
    const id = workspace()?.id;
    if (!id) return;
    try {
      const notes = await call("note_list", { workspaceId: id, notebookId: null });
      if (notes.length === 0) {
        setNotice("There are no notebook pages in this project yet.");
        return;
      }
      setPicking(
        notes.map((n: Note) => ({
          id: n.id,
          group: "Notebook pages",
          label: n.title.trim() || "Untitled",
          icon: "notebook" as const,
          run: () => {
            addContext(noteToAttachment(n));
            box.focus();
          },
        })),
      );
    } catch (e) {
      setNotice(message(e));
    }
  };
  const chooseTab = () =>
    setPicking(
      tabs
        .filter((t) => t.url !== "nagi:newtab" && t.id !== props.pageId)
        .map((t) => ({
          id: t.id,
          group: "Open tabs",
          label: t.title || t.url,
          detail: t.url,
          icon: "browse" as const,
          run: () => void readPage(t.id, "page"),
        })),
    );

  const add = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(e.currentTarget, "Add to this message", [
      ...(props.pageId
        ? [
            {
              label: "Selected text on the page",
              icon: "research" as const,
              onSelect: () => void readPage(props.pageId as string, "selection"),
            },
            {
              label: "The whole page",
              icon: "browse" as const,
              onSelect: () => void readPage(props.pageId as string, "page"),
            },
          ]
        : []),
      {
        label: "Another open tab…",
        icon: "split",
        disabled: !tabs.some((t) => t.url !== "nagi:newtab" && t.id !== props.pageId),
        onSelect: chooseTab,
      },
      { label: "A notebook page…", icon: "notebook", onSelect: () => void chooseNote() },
      { label: "Paste text…", icon: "edit", onSelect: () => setPasting(true) },
    ]);

  const choose = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(
      e.currentTarget,
      "Provider",
      (providers() ?? []).flatMap((p) => {
        const why = p.reason ?? (building() ? null : p.readingReason);
        const pick = (model: string | null) => () => patchDraft({ provider: p.id, model });
        const current = using()?.id === p.id;
        return [
          { heading: p.name },
          ...(why
            ? [{ label: why, disabled: true, onSelect: () => {} }]
            : [
                {
                  label: "Its own default model",
                  checked: current && draft().model === null,
                  onSelect: pick(null),
                },
                ...p.models.map((m) => ({
                  label: m.name,
                  checked: current && draft().model === m.id,
                  onSelect: pick(m.id),
                })),
              ]),
        ];
      }),
    );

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
        if (dropped) addContext(dropped);
      }}
    >
      <Show when={notice()}>
        {(said) => (
          <p class="cv-notice" role="alert">
            {said().text}
            <For each={said().actions}>
              {(action) => (
                <button
                  type="button"
                  class="cv-link"
                  onClick={() => {
                    setNotice(null);
                    action.run();
                  }}
                >
                  {action.label}
                </button>
              )}
            </For>
            <Show when={said().paste}>
              <button type="button" class="cv-link" onClick={() => setPasting(true)}>
                Paste text instead
              </button>
            </Show>
          </p>
        )}
      </Show>
      <Show when={blocked()}>
        {(why) => (
          <p class="cv-notice" role="status">
            {why().text}
            <Show when={why().action}>
              {(a) => (
                <button type="button" class="cv-link" onClick={() => a().run()}>
                  {a().label}
                </button>
              )}
            </Show>
          </p>
        )}
      </Show>
      <Show when={newRecipient()}>
        {(next) => (
          <div class="cv-notice" role="alert">
            <span>
              {next().provider.name} has not seen all of this conversation. Sending shares{" "}
              {next().keys.length === 1 ? "1 earlier item" : `${next().keys.length} earlier items`}{" "}
              with it.
            </span>
            <button
              type="button"
              class="cv-link"
              onClick={() => share(next().provider.id, next().keys)}
            >
              Share with {next().provider.name}
            </button>
            <button type="button" class="cv-link" onClick={leaveEarlier}>
              Leave earlier messages out
            </button>
          </div>
        )}
      </Show>
      <Show when={pasting()}>
        <PasteBox
          onDone={() => {
            setPasting(false);
            box.focus();
          }}
        />
      </Show>
      <div class="cv-box">
        <ContextList onOpenUrl={props.onOpenUrl} exact={exact()} />
        <textarea
          ref={box}
          rows={props.compact ? 2 : 3}
          aria-label={building() ? "What should change?" : "Ask a question"}
          placeholder={building() ? "Describe the change" : "Ask a question"}
          onInput={(e) => patchDraft({ text: e.currentTarget.value })}
          onBlur={() => setSendNext(false)}
          onKeyDown={(e) => {
            setSendNext(false);
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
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
          <button
            type="button"
            class="cv-provider"
            aria-haspopup="menu"
            disabled={!providers()}
            onClick={choose}
          >
            <span>
              {using()
                ? destination(using() as AgentProvider, draft().model)
                : providers()
                  ? "Provider"
                  : "Checking…"}
            </span>
            <Icon name="down" size={12} />
          </button>
          <Show
            when={activeRun()}
            fallback={
              <Button ref={sendButton} kind="primary" disabled={!ready()} onClick={submit}>
                Send
              </Button>
            }
          >
            {(run) => (
              <Button
                disabled={!canStop()}
                onClick={() => void call("agent_cancel", { runId: run().id }).catch(() => {})}
              >
                Stop
              </Button>
            )}
          </Show>
        </div>
      </div>
      <div class="cv-terms">
        <Show when={building()}>
          <label title={using()?.helpersReason ?? undefined}>
            <input
              type="checkbox"
              disabled={!!using()?.helpersReason}
              checked={draft().helpers && !using()?.helpersReason}
              onChange={(e) => patchDraft({ helpers: e.currentTarget.checked })}
            />
            Can hand work to helpers
          </label>
          <Show when={runs().some((r) => r.mode === "ask" && !isActive(r.state))}>
            <label>
              <input
                type="checkbox"
                checked={draft().withReading}
                onChange={(e) => patchDraft({ withReading: e.currentTarget.checked })}
              />
              Also send earlier questions and pages
            </label>
          </Show>
          <Show
            when={undecidedRun()}
            fallback={
              <span>
                {using()?.id === "codex"
                  ? "Works in a separate copy. Codex runs commands in a sandbox of its own, without asking you first."
                  : "Works in a separate copy. Commands you allow still run with your own rights."}
              </span>
            }
          >
            <span>
              {continuedRun()
                ? "Carries on from the changes that wait for your decision."
                : "Starts from the project, without the changes that wait for your decision."}{" "}
              <button type="button" class="cv-link" onClick={() => carryOn(!continuedRun())}>
                {continuedRun() ? "Start from the project instead" : "Carry on from them instead"}
              </button>
            </span>
          </Show>
        </Show>
        <Show when={leftOut().length > 0}>
          <span>
            {leftOut().length} left out.{" "}
            <button type="button" class="cv-link" onClick={putBack}>
              Put back
            </button>
          </span>
        </Show>
        <Show when={draft().text.trim() || turn().context.length + turn().earlier.length > 0}>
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
