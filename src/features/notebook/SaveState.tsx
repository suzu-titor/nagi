import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { flushPages, saveProblem, saveStatus } from "./pages";

const SHOWN = 2_000;

/** Says "Saved" for a moment. Only a problem stays, with the reason for it. */
export function SaveState(props: { noteId: string }) {
  const [saved, setSaved] = createSignal(false);
  createEffect(() => {
    props.noteId;
    const now = saveStatus(props.noteId) === "saved";
    setSaved(now);
    if (!now) return;
    const timer = setTimeout(() => setSaved(false), SHOWN);
    onCleanup(() => clearTimeout(timer));
  });
  const refused = () => saveStatus(props.noteId) === "refused";
  const words = () =>
    [
      "Not saved.",
      saveProblem(props.noteId),
      // Trying again does not help here, so it says what is at stake.
      refused() ? "Your text is only here until you close Nagi." : "Your text is still here.",
    ]
      .filter(Boolean)
      .join(" ");
  return (
    <Show
      when={refused() || saveStatus(props.noteId) === "failed"}
      fallback={
        <span class="nb-saved" role="status">
          {saved() ? "Saved" : ""}
        </span>
      }
    >
      <span class="nb-unsaved" role="alert">
        {words()}
        <Show when={!refused()}>
          <button type="button" onClick={() => void flushPages(props.noteId)}>
            Try again
          </button>
        </Show>
      </span>
    </Show>
  );
}
