import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { IconButton } from "./Button";
import { leave } from "./motion";

interface ToastState {
  message: string;
  error: boolean;
  action?: { label: string; run: () => void };
  /**
   * For a message that is the only way back from something. It takes the place of the one with the
   * same key, and any other message only goes in front of it for a while.
   */
  key?: string;
  /** While this is true nobody is there to read it, so its time does not run. */
  hold?: () => boolean;
}

/** The last one shows. Only messages with a key wait behind it. */
const [toasts, setToasts] = createSignal<ToastState[]>([]);
const toast = () => toasts().at(-1) ?? null;
const SHOWN = 5000;
const SHOWN_LONGER = 9000;

/** Returns whether the message can still be used. */
export function showToast(
  message: string,
  options: Partial<Omit<ToastState, "message">> = {},
): () => boolean {
  const next = { ...options, message, error: options.error ?? false };
  setToasts((all) => [...all.filter((t) => t.key && t.key !== next.key), next]);
  return () => toasts().includes(next);
}
/** Takes back the one with this key, if it is still there. */
export const dismissKey = (key: string) => {
  setToasts((all) => all.filter((t) => t.key !== key));
};
export const dismissToast = () => {
  setToasts((all) => all.slice(0, -1));
};

function Capsule(props: { toast: ToastState }) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let root!: HTMLDivElement;
  const hold = () => clearTimeout(timer);
  const start = () => {
    hold();
    if (props.toast.hold?.()) return;
    const longer = props.toast.error || props.toast.key;
    timer = setTimeout(dismissToast, longer ? SHOWN_LONGER : SHOWN);
  };
  createEffect(start);
  onCleanup(hold);
  onCleanup(() => leave(root, { opacity: 0, translate: "0 -4px" }));
  return (
    <div
      ref={root}
      class="ui-toast"
      onPointerEnter={hold}
      onPointerLeave={start}
      onFocusIn={hold}
      onFocusOut={start}
    >
      <span title={props.toast.message}>{props.toast.message}</span>
      <Show when={props.toast.action}>
        {(action) => (
          <button
            type="button"
            class="ui-toast-action"
            onClick={() => {
              dismissToast();
              action().run();
            }}
          >
            {action().label}
          </button>
        )}
      </Show>
      <IconButton icon="close" label="Dismiss" size={14} onClick={dismissToast} />
    </div>
  );
}

/**
 * Sits in the toolbar over the address field. A message lasting several seconds
 * must not cover the document, because that would freeze the page underneath.
 */
export function ToastHost() {
  return (
    <div class="ui-toast-host" role={toast()?.error ? "alert" : "status"}>
      <Show when={toast()} keyed>
        {(t) => <Capsule toast={t} />}
      </Show>
    </div>
  );
}
