import { createResource, createSignal, For, Show } from "solid-js";
import type { Branch } from "../../lib/commands/build";
import { call } from "../../lib/ipc";
import { Button, Popover } from "../../ui";

/** Search, create or switch the branch of the folder this conversation works in. */
export function BranchMenu(props: {
  workspaceId: string;
  threadId: string | null;
  branch: string | null;
  onChanged: () => void;
}) {
  const [open, setOpen] = createSignal<HTMLElement | null>(null);
  const [query, setQuery] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [branches] = createResource(
    () => (open() ? props.workspaceId : null),
    (workspaceId) => call("git_branches", { workspaceId, threadId: props.threadId }),
  );
  const shown = () => {
    const q = query().trim().toLowerCase();
    return (branches() ?? []).filter((b) => !q || b.name.toLowerCase().includes(q));
  };
  const go = async (branch: string, create: boolean) => {
    setError(null);
    try {
      await call("git_switch", {
        workspaceId: props.workspaceId,
        threadId: props.threadId,
        branch,
        create,
      });
      setOpen(null);
      props.onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <>
      <Button
        kind="quiet"
        data-size="small"
        aria-haspopup="dialog"
        onClick={(e) => setOpen(e.currentTarget)}
      >
        {props.branch ?? "No branch"}
      </Button>
      <Show when={open()}>
        {(anchor) => (
          <Popover anchor={anchor()} label="Branch" onClose={() => setOpen(null)}>
            <div class="branch-menu">
              <input
                aria-label="Find a branch"
                value={query()}
                onInput={(e) => setQuery(e.currentTarget.value)}
                autofocus
              />
              <ul>
                <For each={shown()}>
                  {(b: Branch) => (
                    <li>
                      <button
                        type="button"
                        disabled={b.current || !!b.usedIn}
                        onClick={() => void go(b.remote ? b.name : b.name, false)}
                      >
                        {b.name}
                        {b.current ? " (current)" : ""}
                        {b.usedIn ? " (in another folder)" : ""}
                      </button>
                    </li>
                  )}
                </For>
              </ul>
              <Show when={query().trim() && !shown().some((b) => b.name === query().trim())}>
                <Button kind="plain" onClick={() => void go(query().trim(), true)}>
                  Create {query().trim()}
                </Button>
              </Show>
              <Show when={error()}>
                <p role="alert">{error()}</p>
              </Show>
            </div>
          </Popover>
        )}
      </Show>
    </>
  );
}
