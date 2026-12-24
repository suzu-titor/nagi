import { createSignal, onCleanup, Show } from "solid-js";
import { IconButton } from "./Button";
import { leave } from "./motion";

interface ToastState {
  message: string;
  error: boolean;
  action?: { label: string; run: () => void };
}

const [toast, setToast] = createSignal<ToastState | null>(null);
const SHOWN = 5000;
const SHOWN_ERROR = 9000;

export function showToast(
  message: string,
  options: { action?: ToastState["action"]; error?: boolean } = {},
): void {
  setToast({ message, error: options.error ?? false, action: options.action });
}
export const dismissToast = () => setToast(null);

function Capsule(props: { toast: ToastState }) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let root!: HTMLDivElement;
  const hold = () => clearTimeout(timer);
  const start = () => {
    hold();
    timer = setTimeout(dismissToast, props.toast.error ? SHOWN_ERROR : SHOWN);
  };
  start();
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
