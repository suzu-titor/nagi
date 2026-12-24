import { createEffect, createResource, on, onCleanup } from "solid-js";
import { workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { reviewTick } from "./review-state";

/**
 * The branch and how many files differ from the last commit, or null without Git
 * or trust. Reads only while `wanted`.
 */
export function createGitSummary(wanted: () => boolean) {
  const source = () => {
    const w = workspace();
    return wanted() && w?.trusted && w.path ? w.id : null;
  };
  const [status, { refetch }] = createResource(source, (workspaceId) =>
    // A missing Git or a broken repository only means there is nothing to show.
    call("git_status", { workspaceId }).catch(() => null),
  );
  const refresh = () => void refetch();
  createEffect(on(reviewTick, refresh, { defer: true }));
  window.addEventListener("focus", refresh);
  onCleanup(() => window.removeEventListener("focus", refresh));

  return () => {
    const now = source() ? status.latest : null;
    return now?.repository ? { branch: now.branch, changed: now.files.length } : null;
  };
}
