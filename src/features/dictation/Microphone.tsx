import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { IconButton } from "../../ui";
import { settingsOpen } from "../settings/state";
import { bindShortcuts, keysOf } from "../shell/shortcuts";
import { ModelDialog } from "./ModelDialog";
import { dictation, lookForModel, report } from "./model";
import { isActive, listen, type Phase, stop } from "./session";
import "./dictation.css";

const LABELS: Record<Phase, string> = {
  idle: "Dictate",
  starting: "Stop dictation",
  listening: "Stop dictation",
  finishing: "Writing the last words",
};

/** Presses the microphone of the box with the keyboard, or else the first one on screen. */
function press(): boolean {
  const here = document.activeElement?.closest(".cv-box")?.querySelector(".dictate");
  const shown = [...document.querySelectorAll(".dictate")].find((b) => b.getClientRects().length);
  const button = here ?? shown;
  if (!(button instanceof HTMLButtonElement)) return false;
  button.click();
  return true;
}

/** The microphone in a message box. `message` changes when the box gets another message. */
export function Microphone(props: { box: () => HTMLTextAreaElement; message: () => unknown }) {
  const [phase, setPhase] = createSignal<Phase>("idle");
  const [level, setLevel] = createSignal(0);
  const [asking, setAsking] = createSignal(false);
  const message = createMemo(() => props.message());

  onMount(() => onCleanup(bindShortcuts({ dictate: press })));
  createEffect(on(message, () => stop(props.box(), "drop"), { defer: true }));
  createEffect(() => {
    if (!dictation().on || settingsOpen()) stop(props.box(), "drop");
  });
  onCleanup(() => stop(props.box(), "drop"));

  async function toggle() {
    const box = props.box();
    if (isActive(box)) return stop(box, "keep");
    const mine = message();
    try {
      if (!(await lookForModel())) return setAsking(true);
    } catch (error) {
      return report(error, "Nagi could not look for the speech model. Try again.");
    }
    if (isActive(box) || message() !== mine) return;
    box.focus();
    await listen(box, { same: () => message() === mine, phase: setPhase, level: setLevel });
  }

  return (
    <Show when={dictation().on}>
      <span class="dictation" data-phase={phase()} style={{ "--level": level().toFixed(2) }}>
        <IconButton
          class="dictate"
          keys={keysOf("dictate")}
          disabled={phase() === "finishing"}
          icon={phase() === "listening" ? "stop" : "microphone"}
          label={LABELS[phase()]}
          onClick={() => void toggle()}
        />
        <span class="ui-hidden" role="status">
          {phase() === "listening" ? "Listening" : ""}
        </span>
      </span>
      <ModelDialog open={asking()} onClose={() => setAsking(false)} />
    </Show>
  );
}
