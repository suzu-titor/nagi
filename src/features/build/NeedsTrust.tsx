import { createSignal, Show } from "solid-js";
import { setWorkspace, workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";

/** Shown in place of anything that would run code from an untrusted project. */
export function NeedsTrust(props: { reason: string }) {
  const [error, setError] = createSignal<string | null>(null);
  const trust = async () => {
    const current = workspace();
    if (!current) return;
    try {
      setWorkspace(await call("workspace_set_trusted", { id: current.id, trusted: true }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div class="build-empty">
      <h2>Trust this project?</h2>
      <p>{props.reason}</p>
      <p>Only trust projects from people you trust. Their scripts will be able to run as you.</p>
      <button type="button" class="build-primary" onClick={trust}>
        Trust {workspace()?.name}
      </button>
      <Show when={error()}>
        <p role="alert">{error()}</p>
      </Show>
    </div>
  );
}
