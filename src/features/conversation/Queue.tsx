import { createSignal, For, Show } from "solid-js";
import type { WaitingMessage } from "../../lib/commands/build";
import { Button, Icon } from "../../ui";
import { nameOf } from "./mentions";
import { focusComposer } from "./state";
import { fileSize, isUpload } from "./uploads";
import {
  editing,
  editWaiting,
  goOn,
  queue,
  removeWaiting,
  sendNow,
  setEditing,
  useQueue,
} from "./waiting";

/** This many are always on screen. */
const FEW = 3;

/** Messages that wait until the build before them has ended, at the end of the conversation. */
export function Queue() {
  useQueue();
  const [all, setAll] = createSignal(false);
  const shown = () => (all() ? queue.messages : queue.messages.slice(0, FEW));
  const more = () => queue.messages.length - FEW;
  return (
    <Show when={queue.messages.length > 0}>
      <section class="bq" aria-label="Waiting messages">
        <Show when={queue.held}>
          <p class="bq-held" role="status">
            Paused. These messages wait until you go on.
            <button type="button" class="cv-link" onClick={() => void goOn()}>
              Go on
            </button>
          </p>
        </Show>
        <ol>
          <For each={shown()}>{(message) => <Waiting message={message} />}</For>
        </ol>
        <Show when={more() > 0}>
          <button
            type="button"
            class="bq-more"
            aria-expanded={all()}
            onClick={() => setAll((v) => !v)}
          >
            {all() ? "Show fewer" : `Show ${more()} more`}
          </button>
        </Show>
      </section>
    </Show>
  );
}

function Waiting(props: { message: WaitingMessage }) {
  /** What goes along and is not named in the words. */
  const along = () => props.message.context.filter((item) => nameOf(item) === null);
  const [busy, setBusy] = createSignal(false);
  const act = (work: (id: string) => Promise<unknown>) => async () => {
    if (busy()) return;
    setBusy(true);
    await work(props.message.id).finally(() => setBusy(false));
    focusComposer();
  };
  return (
    <li>
      <Show when={editing() === props.message.id} fallback={<p>{props.message.text}</p>}>
        <Editing message={props.message} />
      </Show>
      <Show when={along().length > 0}>
        <small>
          {along()
            .map((item) => (isUpload(item) ? `${item.title}, ${fileSize(item.bytes)}` : item.title))
            .join(" and ")}
        </small>
      </Show>
      <Show when={editing() !== props.message.id}>
        <div class="bq-acts">
          <span>
            <Icon name="clock" size={12} />
            Waiting
          </span>
          <button type="button" disabled={busy()} onClick={act(sendNow)}>
            Send now
          </button>
          <button type="button" disabled={busy()} onClick={() => setEditing(props.message.id)}>
            Edit
          </button>
          <button type="button" disabled={busy()} onClick={act(removeWaiting)}>
            Remove
          </button>
        </div>
      </Show>
    </li>
  );
}

/** Changed where it stands, so that what is being written in the box stays there. */
function Editing(props: { message: WaitingMessage }) {
  const [text, setText] = createSignal(props.message.text);
  const done = () => {
    setEditing(null);
    focusComposer();
  };
  const save = async () => {
    const next = text().trim();
    if (!next) return;
    const context = JSON.parse(JSON.stringify(props.message.context));
    if (await editWaiting(props.message.id, { text: next, context })) done();
  };
  const grow = (box: HTMLTextAreaElement) => {
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 240)}px`;
  };
  return (
    <div class="bq-edit">
      <textarea
        ref={(box) =>
          queueMicrotask(() => {
            box.focus();
            box.setSelectionRange(box.value.length, box.value.length);
            grow(box);
          })
        }
        rows={1}
        aria-label="Waiting message"
        value={props.message.text}
        onInput={(e) => {
          setText(e.currentTarget.value);
          grow(e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (e.isComposing) return;
          if (e.key === "Escape") {
            e.stopPropagation();
            done();
          } else if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void save();
          }
        }}
      />
      <div class="cv-actions">
        <Button data-size="small" disabled={!text().trim()} onClick={() => void save()}>
          Save
        </Button>
        <Button data-size="small" kind="quiet" onClick={done}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
