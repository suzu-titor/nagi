import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { flushPages, saveStatus } from "./pages";

const SHOWN = 2_000;

/** Says "Saved" for a moment. Only a problem stays. */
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
  return (
    <Show
      when={saveStatus(props.noteId) === "failed"}
      fallback={
        <span class="nb-saved" role="status">
          {saved() ? "Saved" : ""}
        </span>
      }
    >
      <span class="nb-unsaved" role="alert">
        Not saved. Your text is still here.
        <button type="button" onClick={() => void flushPages(props.noteId)}>
          Try again
        </button>
      </span>
    </Show>
  );
}
