import { createUniqueId, type JSX, onCleanup, onMount, Show } from "solid-js";
import { IconButton } from "./Button";
import { comesBack, leave } from "./motion";
import { holdOverlay } from "./overlay";

interface DialogProps {
  title: string;
  onClose: () => void;
  children: JSX.Element;
  /** Buttons along the bottom. */
  footer?: JSX.Element;
  size?: "small" | "medium";
}

function Surface(props: DialogProps) {
  holdOverlay({ modal: true });
  const id = createUniqueId();
  const back = document.activeElement as HTMLElement | null;
  let root!: HTMLDialogElement;
  onMount(() => {
    comesBack(root);
    root.showModal();
    root.querySelector<HTMLElement>("[autofocus]")?.focus();
  });
  onCleanup(() => {
    leave(root, { opacity: 0, scale: "0.98" }, { overlay: true });
    if (root.open) root.close();
    back?.focus?.({ preventScroll: true });
  });
  return (
    <dialog
      ref={root}
      class="ui-dialog"
      data-size={props.size ?? "small"}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        // A nested dialog's Escape bubbles through Solid's tree.
        if (e.target === root) props.onClose();
      }}
      onPointerDown={(e) => {
        // The backdrop is the dialog element itself, outside its content.
        if (e.target === root) props.onClose();
      }}
    >
      <div class="ui-dialog-body">
        <header>
          <h2 id={id}>{props.title}</h2>
          <IconButton icon="close" label="Close" onClick={() => props.onClose()} />
        </header>
        <div class="ui-dialog-content">{props.children}</div>
        <Show when={props.footer}>
          <footer>{props.footer}</footer>
        </Show>
      </div>
    </dialog>
  );
}

/** A modal in the browser's top layer, which traps focus and makes the rest inert. */
export function Dialog(props: DialogProps & { open: boolean }) {
  return (
    <Show when={props.open}>
      <Surface {...props} />
    </Show>
  );
}
