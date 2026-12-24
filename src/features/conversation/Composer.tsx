import { createEffect, createSignal, on, onMount, Show } from "solid-js";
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
  chosenProvider,
  composerFocus,
  continuedRun,
  draft,
  loadProviders,
  newRecipient,
  notice,
  patchDraft,
  providers,
  removeContext,
  send,
  sending,
  setNotice,
  takeFocus,
  turn,
} from "./state";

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
    addContext({
      kind: "note",
      id: crypto.randomUUID(),
      title: "Pasted text",
      content,
      sources: [],
    });
    props.onDone();
  };
  return (
    <div class="cv-paste">
      <textarea
        ref={box}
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
  let box!: HTMLTextAreaElement;
  const [over, setOver] = createSignal(false);
  const [exact, setExact] = createSignal(false);
  const [pasting, setPasting] = createSignal(false);
  const [picking, setPicking] = createSignal<Command[] | null>(null);
  const [shared, setShared] = createSignal<string | null>(null);

  onMount(() => {
    if (!providers()) void loadProviders().catch((e) => setNotice(message(e)));
  });
  createEffect(
    on(composerFocus, () => {
      if (takeFocus()) requestAnimationFrame(() => box.focus());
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

  const building = () => draft().mode === "build";
  const using = chosenProvider;
  const recipient = () => (newRecipient()?.id === shared() ? undefined : newRecipient());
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
        text: `No provider is ready. ${all.flatMap((x) => (x.reason ? [x.reason] : [])).join(" ")}`,
        action: { label: "Check again", run: () => void loadProviders().catch(() => {}) },
      };
    }
    if (!p.available) return { text: p.reason ?? `${p.name} is not ready.` };
    if (!building() && p.readingReason) return { text: p.readingReason };
    return turn().problem ? { text: turn().problem as string } : null;
  };
  const ready = () =>
    !!using() && !blocked() && !recipient() && draft().text.trim() !== "" && !sending();

  const submit = () => {
    if (ready() && !activeRun()) void send().then(() => box.focus());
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
        e.preventDefault();
        setOver(false);
        const dropped: ContextAttachment | null = readDroppedAttachment(e);
        if (dropped) addContext(dropped);
      }}
    >
      <Show when={notice()}>
        {(text) => (
          <p class="cv-notice" role="alert">
            {text()}
            <button type="button" class="cv-link" onClick={() => setPasting(true)}>
              Paste text instead
            </button>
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
      <Show when={recipient()}>
        {(p) => (
          <div class="cv-notice" role="alert">
            <span>
              {p().name} has not seen this conversation. Sending shares{" "}
              {turn().earlier.length + turn().carried.length} earlier items with it.
            </span>
            <button type="button" class="cv-link" onClick={() => setShared(p().id)}>
              Share with {p().name}
            </button>
            <button
              type="button"
              class="cv-link"
              onClick={() => {
                for (const run of turn().earlier) removeContext(run.id);
                for (const item of turn().carried) removeContext(`${item.kind}:${item.id}`);
              }}
            >
              Leave them out
            </button>
          </div>
        )}
      </Show>
      <Show when={pasting()}>
        <PasteBox
          onDone={() => {
            setPasting(false);
            setNotice(null);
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
          onKeyDown={(e) => {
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
              {using() ? destination(using() as AgentProvider, draft().model) : "Provider"}
            </span>
            <Icon name="down" size={12} />
          </button>
          <Show
            when={activeRun()}
            fallback={
              <Button kind="primary" disabled={!ready()} onClick={submit}>
                Send
              </Button>
            }
          >
            {(run) => (
              <Button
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
          <label>
            <input
              type="checkbox"
              checked={draft().helpers}
              onChange={(e) => patchDraft({ helpers: e.currentTarget.checked })}
            />
            Can hand work to helpers
          </label>
          <span>
            {continuedRun()
              ? "Carries on from the changes that wait for your decision."
              : "Works in a separate copy. Commands you allow still run with your own rights."}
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
