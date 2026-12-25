import { createEffect, createResource, on, onCleanup, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { Button } from "../../ui";
import { DiffView } from "./DiffView";
import { reviewTick } from "./review-state";

/** Uncommitted changes in the open project. */
export function ReviewPane() {
  const source = () => {
    const w = workspace();
    return w?.trusted && w.path ? w.id : null;
  };
  const [data, { refetch }] = createResource(source, async (workspaceId) => {
    const status = await call("git_status", { workspaceId });
    if (!status.repository) return { status, diff: "" };
    const fresh = status.files.filter((f) => f.status === "??").slice(0, 100);
    const parts = await Promise.all([
      call("git_diff", { workspaceId, path: null }),
      ...fresh.map((f) => call("git_diff", { workspaceId, path: f.path })),
    ]);
    return { status, diff: parts.join("\n") };
  });
  /** Reading `latest` throws while there is an error, even after an earlier success. */
  const latest = () => (data.error ? undefined : data.latest);
  const failure = () => {
    const e: unknown = data.error;
    return e instanceof Error ? e.message : String(e);
  };
  const refresh = () => void refetch();
  createEffect(on(reviewTick, refresh, { defer: true }));
  window.addEventListener("focus", refresh);
  onCleanup(() => window.removeEventListener("focus", refresh));

  return (
    <section class="build-fill" aria-label="Changes">
      <header class="build-head">
        <Show when={latest()?.status.branch}>
          {(branch) => <span class="build-branch">{branch()}</span>}
        </Show>
        <Button kind="quiet" data-size="small" onClick={refresh}>
          Refresh
        </Button>
      </header>
      <Show when={data.error}>
        <p role="alert" class="build-notice">
          {failure()}
        </p>
      </Show>
      <div class="build-scroll">
        <Show when={latest()}>
          {(d) => (
            <Show
              when={d().status.repository}
              fallback={<div class="build-empty">This folder doesn't use Git yet.</div>}
            >
              <Show
                when={d().status.files.length > 0}
                fallback={<div class="build-empty">No changes since the last commit.</div>}
              >
                <DiffView diff={d().diff} />
              </Show>
            </Show>
          )}
        </Show>
      </div>
    </section>
  );
}
