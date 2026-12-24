import { createSignal, For, Show } from "solid-js";
import type { ContextAttachment, Note } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import {
  attachmentKey,
  hasAttachmentDrag,
  noteToAttachment,
  readDroppedAttachment,
  withAttachment,
} from "./attachments";
import { IconAttach, IconClose } from "./icons";
import { charCount } from "./limits";
import { buildPrompt } from "./prompt";
import "./context-tray.css";

export function ContextTray(props: {
  workspaceId: string;
  text: string;
  attachments: ContextAttachment[];
  onAttachmentsChange: (attachments: ContextAttachment[]) => void;
  onOpenUrl?: (url: string) => void;
}) {
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({});
  const [picking, setPicking] = createSignal(false);
  const [notes, setNotes] = createSignal<Note[]>([]);
  const [pickError, setPickError] = createSignal<string | null>(null);
  const [showPrompt, setShowPrompt] = createSignal(false);
  const [dropActive, setDropActive] = createSignal(false);

  function add(attachment: ContextAttachment): void {
    const { attachments, problem } = withAttachment(props.attachments, attachment);
    setPickError(problem ?? null);
    if (!problem) props.onAttachmentsChange(attachments);
  }

  function remove(attachment: ContextAttachment): void {
    const key = attachmentKey(attachment);
    props.onAttachmentsChange(props.attachments.filter((item) => attachmentKey(item) !== key));
  }

  function onDrop(event: DragEvent): void {
    event.preventDefault();
    setDropActive(false);
    const attachment = readDroppedAttachment(event);
    if (attachment) add(attachment);
  }

  async function openPicker(): Promise<void> {
    setPickError(null);
    setPicking(true);
    try {
      setNotes(await call("note_list", { workspaceId: props.workspaceId }));
    } catch (cause) {
      setPickError(cause instanceof AppError ? cause.message : "Notes could not be loaded.");
    }
  }

  function sourceLabel(attachment: ContextAttachment): string {
    if (attachment.kind === "exchange") return "Last request and reply";
    if (attachment.kind === "file") return attachment.path;
    if (attachment.source) return attachment.source.title.trim() || attachment.source.url;
    return "No source";
  }

  return (
    <section
      class="context-tray"
      classList={{ dropping: dropActive() }}
      aria-label="Attachments"
      onDragOver={(event) => {
        if (!hasAttachmentDrag(event)) return;
        event.preventDefault();
        setDropActive(true);
      }}
      onDragLeave={() => setDropActive(false)}
      onDrop={onDrop}
    >
      <Show when={props.attachments.length > 0}>
        <ul class="tray-list">
          <For each={props.attachments}>
            {(attachment) => {
              const key = attachmentKey(attachment);
              return (
                <li class="tray-item">
                  <div class="tray-item-head">
                    <div>
                      <p class="tray-title">{attachment.title.trim() || "Untitled"}</p>
                      <p class="tray-meta">
                        <Show
                          when={"source" in attachment && attachment.source}
                          fallback={<span>{sourceLabel(attachment)}</span>}
                        >
                          {(source) => (
                            <button
                              type="button"
                              class="text-btn"
                              onClick={() => props.onOpenUrl?.(source().url)}
                            >
                              {sourceLabel(attachment)}
                            </button>
                          )}
                        </Show>
                        <span>{charCount(attachment.content)} characters</span>
                      </p>
                    </div>
                    <button
                      type="button"
                      class="icon-btn"
                      aria-label={`Remove ${attachment.title.trim() || "attachment"}`}
                      onClick={() => remove(attachment)}
                    >
                      <IconClose />
                    </button>
                  </div>
                  <button
                    type="button"
                    class="text-btn"
                    aria-expanded={Boolean(expanded()[key])}
                    onClick={() => setExpanded((current) => ({ ...current, [key]: !current[key] }))}
                  >
                    {expanded()[key] ? "Hide exact text" : "Show exact text"}
                  </button>
                  <Show when={expanded()[key]}>
                    <pre class="tray-exact">{attachment.content}</pre>
                  </Show>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>

      <div class="tray-bar">
        <button
          type="button"
          class="text-btn"
          title="You can also drag a note here"
          onClick={() => void openPicker()}
        >
          <IconAttach />
          Attach note
        </button>
        <button
          type="button"
          class="text-btn"
          aria-expanded={showPrompt()}
          onClick={() => setShowPrompt((value) => !value)}
        >
          {showPrompt() ? "Hide what will be sent" : "Show exactly what will be sent"}
        </button>
      </div>
      <Show when={showPrompt()}>
        <pre class="tray-prompt">{buildPrompt(props.text, props.attachments)}</pre>
      </Show>

      <Show when={picking()}>
        <div class="tray-picker" role="dialog" aria-label="Attach note">
          <div class="tray-picker-bar">
            <p>Choose a note to attach</p>
            <button type="button" class="text-btn" onClick={() => setPicking(false)}>
              Close
            </button>
          </div>
          <Show when={pickError()}>
            {(message) => (
              <p class="notebook-banner" role="alert">
                {message()}
              </p>
            )}
          </Show>
          <Show
            when={notes().length > 0}
            fallback={
              <p class="empty">
                There are no notes in this project yet. Create one in the notebook first.
              </p>
            }
          >
            <ul>
              <For each={notes()}>
                {(note) => (
                  <li>
                    <button
                      type="button"
                      class="note-choice"
                      onClick={() => {
                        add(noteToAttachment(note));
                        setPicking(false);
                      }}
                    >
                      {note.title.trim() || "Untitled"}
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>
      </Show>
    </section>
  );
}
