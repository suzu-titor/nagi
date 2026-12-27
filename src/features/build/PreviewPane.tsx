import { type Component, createEffect, on, Show } from "solid-js";
import { previewTabId, session } from "../../lib/app-state";
import { Button } from "../../ui";
import { PickBar, PickButton } from "../annotate";
import {
  command,
  error,
  previewFrom,
  previewRun,
  reloadPreview,
  setCommand,
  startPreview,
  status,
  stopPreview,
} from "./preview-state";
import { reviewTick } from "./review-state";

/** Runs the project and shows it as an ordinary, unprivileged page. */
export function PreviewPane(props: { browser: Component<{ tabId: string }> }) {
  createEffect(on(reviewTick, reloadPreview, { defer: true }));

  return (
    <section class="build-fill" aria-label="Preview">
      <header class="build-head">
        <Show
          when={status() === "running"}
          fallback={
            <>
              <input
                class="ui-field"
                aria-label="Preview command"
                placeholder="Serve files, or a command such as npm run dev"
                value={command()}
                onInput={(e) => setCommand(e.currentTarget.value)}
                onKeyDown={(e) => e.key === "Enter" && void startPreview()}
              />
              <Button
                kind="primary"
                disabled={status() === "starting"}
                onClick={() => void startPreview()}
              >
                {status() === "starting" ? "Starting…" : "Start preview"}
              </Button>
            </>
          }
        >
          <span class="build-branch">{session.previewUrl}</span>
          <PickButton tabId={previewTabId()} />
          <Button kind="quiet" data-size="small" onClick={reloadPreview}>
            Reload
          </Button>
          <Button kind="quiet" data-size="small" onClick={() => void stopPreview()}>
            Stop
          </Button>
        </Show>
      </header>
      <Show when={previewRun()}>
        <p role="status" class="build-notice">
          {status() === "running"
            ? "These are the proposed changes. Your project has not changed."
            : "Starting runs the proposed changes, not your project."}
          <button type="button" class="build-link" onClick={() => void previewFrom(null)}>
            Show the project instead
          </button>
        </p>
      </Show>
      <Show when={previewTabId()} keyed>
        {(id) => <PickBar tabId={id} />}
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
