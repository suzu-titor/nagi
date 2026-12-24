import { type Component, createEffect, createSignal, on, Show } from "solid-js";
import { previewTabId, session } from "../../lib/app-state";
import {
  error,
  previewingProposal,
  reloadPreview,
  startPreview,
  status,
  stopPreview,
} from "./preview-state";
import { reviewTick } from "./review-state";

/** Runs the project and shows it as an ordinary, unprivileged page. */
export function PreviewPane(props: { browser: Component<{ tabId: string }> }) {
  const [command, setCommand] = createSignal("");
  const start = () => startPreview(command());
  createEffect(on(reviewTick, reloadPreview, { defer: true }));

  return (
    <section class="build-fill" aria-label="Preview">
      <header class="build-head">
        <Show
          when={status() === "running"}
          fallback={
            <>
              <input
                aria-label="Preview command"
                placeholder="Serve files, or a command such as npm run dev"
                value={command()}
                onInput={(e) => setCommand(e.currentTarget.value)}
                onKeyDown={(e) => e.key === "Enter" && void start()}
              />
              <button
                type="button"
                class="build-primary"
                disabled={status() === "starting"}
                onClick={() => void start()}
              >
                {status() === "starting" ? "Starting…" : "Start preview"}
              </button>
            </>
          }
        >
          <span class="build-branch">{session.previewUrl}</span>
          <button type="button" class="build-link" onClick={reloadPreview}>
            Reload
          </button>
          <button type="button" class="build-link" onClick={() => void stopPreview()}>
            Stop
          </button>
        </Show>
      </header>
      <Show when={previewingProposal()}>
        <p role="status" class="build-notice">
          This shows your project as it is now. Proposed changes appear here once you add them.
        </p>
      </Show>
      <Show when={error()}>
        <p role="alert" class="build-notice">
          {error()}
        </p>
      </Show>
      <Show
        when={previewTabId()}
        keyed
        fallback={<div class="build-empty">See your project running here.</div>}
      >
        {(id) => <props.browser tabId={id} />}
      </Show>
    </section>
  );
}
