import { createSignal, onCleanup, Show } from "solid-js";
import { call, on } from "../../lib/ipc";
import { Button, Dialog, showToast } from "../../ui";
import { lookForModel, report } from "./model";
import "./dictation.css";

/** Explains the one download that dictation needs, and does it only when told to. */
export function ModelDialog(props: { open: boolean; onClose: () => void }) {
  const [percent, setPercent] = createSignal<number | null>(null);
  /** The download under way. 0 when there is none, or it was called off. */
  let current = 0;

  function cancel() {
    if (current) void call("dictation_cancel", { id: current }).catch(() => {});
    current = 0;
    setPercent(null);
  }
  function close() {
    cancel();
    props.onClose();
  }
  onCleanup(cancel);

  async function download() {
    const id = Date.now();
    current = id;
    setPercent(0);
    const mine = () => current === id;
    const progress = on("dictation:progress", (now) => mine() && setPercent(now));
    try {
      await call("dictation_download", { id });
      await lookForModel();
      if (!mine()) return;
      showToast("Dictation is ready. Press the microphone and speak.");
      current = 0;
      close();
    } catch (error) {
      if (!mine()) return;
      report(error, "The download could not be saved. Check that there is room on your disk.");
      cancel();
    } finally {
      void progress.then((stop) => stop());
    }
  }

  return (
    <Dialog
      title="Download the speech model?"
      open={props.open}
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button kind="primary" disabled={percent() !== null} onClick={() => void download()}>
            Download
          </Button>
        </>
      }
    >
      <p class="dictation-why">
        Nagi turns speech into text on this PC. What you say is not saved and never leaves it. For
        that it needs Whisper Base, a free model that knows many languages.
      </p>
      <p class="dictation-why">It is 60 MB, comes from Hugging Face, and is downloaded once.</p>
      <Show when={percent() !== null}>
        <progress
          class="dictation-progress"
          aria-label="Speech model downloaded"
          max={100}
          value={percent() ?? 0}
        />
      </Show>
    </Dialog>
  );
}
