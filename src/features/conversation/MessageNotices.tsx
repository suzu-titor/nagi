import { createSignal, For, onMount, Show } from "solid-js";
import { Button } from "../../ui";
import { calledIn } from "../providers/names";
import { type Blocked, leaveEarlier } from "./message";
import { addContext, draft, type newRecipient, notice, setNotice, share } from "./state";

/** What the person should know before this message goes, above the box it stands in. */
export function MessageNotices(props: {
  blocked: Blocked | null;
  stranger: ReturnType<typeof newRecipient>;
  onPaste: () => void;
}) {
  return (
    <>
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
              <button type="button" class="cv-link" onClick={() => props.onPaste()}>
                Paste text instead
              </button>
            </Show>
          </p>
        )}
      </Show>
      <Show when={props.blocked}>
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
            <For each={why().actions}>
              {(a) => (
                <button type="button" class="cv-link" onClick={() => a.run()}>
                  {a.label}
                </button>
              )}
            </For>
          </p>
        )}
      </Show>
      <Show when={props.stranger}>
        {(next) => (
          <div class="cv-notice" role="alert">
            <span>
              {calledIn(next().provider, draft().mode)} has not seen all of this conversation.
              Sending shares{" "}
              {next().keys.length === 1 ? "1 earlier item" : `${next().keys.length} earlier items`}{" "}
              with it.
            </span>
            <button
              type="button"
              class="cv-link"
              onClick={() => share(next().provider.id, next().keys)}
            >
              Share with {calledIn(next().provider, draft().mode)}
            </button>
            <button type="button" class="cv-link" onClick={leaveEarlier}>
              Leave earlier messages out
            </button>
          </div>
        )}
      </Show>
    </>
  );
}

export function PasteBox(props: { onDone: () => void }) {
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
