import { type Component, createEffect, createSignal, on, Show } from "solid-js";
import { previewTabId, session, workspace } from "../../lib/app-state";
import { NeedsTrust } from "./NeedsTrust";
import { error, reloadPreview, startPreview, status, stopPreview } from "./preview-state";
import { reviewTick } from "./review-state";

/** Runs the project and shows it as an ordinary, unprivileged page. */
export function PreviewPane(props: { browser: Component<{ tabId: string }> }) {
  const [command, setCommand] = createSignal("");
  const start = () => startPreview(command());
  createEffect(on(reviewTick, reloadPreview, { defer: true }));

  return (
    <section class="build-fill" aria-label="Preview">
      <Show
        when={workspace()?.trusted}
        fallback={<NeedsTrust reason="The preview runs this project's own code." />}
      >
        <header class="build-head">
          <h2>Preview</h2>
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
      </Show>
    </section>
  );
}
