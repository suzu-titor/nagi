/** The welcome's first question again, for someone who has been here a while. */
import { createEffect, on, Show } from "solid-js";
import { Button, Dialog } from "../../ui";
import { refreshBookmarks } from "../shell/data";
import { createBring } from "./bring";
import { sayBrought } from "./model";
import { BringSheet } from "./Sheets";
import "./welcome.css";

function Form(props: { onClose: () => void; onDone?: () => unknown }) {
  const bring = createBring();
  createEffect(
    on(
      bring.brought,
      (done) => {
        if (!done) return;
        void refreshBookmarks();
        props.onDone?.();
      },
      { defer: true },
    ),
  );
  return (
    <div class="wl-bring">
      <p role="status">
        {bring.problem() ??
          (bring.brought()
            ? sayBrought(bring.brought() as NonNullable<ReturnType<typeof bring.brought>>)
            : "Nagi copies them, and your other browser keeps its own. Nothing leaves this computer.")}
      </p>
      <BringSheet bring={bring} />
      <div class="sh-form-buttons">
        <Show
          when={bring.sources()?.length && !bring.brought()}
          fallback={
            <Button kind="primary" onClick={() => props.onClose()}>
              Done
            </Button>
          }
        >
          <Button kind="quiet" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button
            kind="primary"
            disabled={!bring.ready() || bring.busy()}
            onClick={() => void bring.take()}
          >
            {bring.busy() ? "Bringing them over…" : "Bring them over"}
          </Button>
        </Show>
      </div>
    </div>
  );
}

export function BringDialog(props: { open: boolean; onClose: () => void; onDone?: () => unknown }) {
  return (
    <Dialog open={props.open} title="From another browser" onClose={props.onClose}>
      <Show when={props.open}>
        <Form onClose={props.onClose} onDone={props.onDone} />
      </Show>
    </Dialog>
  );
}
