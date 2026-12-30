import { createEffect, createSignal, For, Show } from "solid-js";
import type { ThreadGroup } from "../../lib/commands/threads";
import { Button, Dialog, Icon, type IconName } from "../../ui";

/** Neutral icon choices for conversation groups and project tiles. */
export const GROUP_ICONS: readonly { id: IconName; label: string }[] = [
  { id: "folder", label: "Folder" },
  { id: "layers", label: "Layers" },
  { id: "sparkles", label: "Sparkles" },
  { id: "build", label: "Build" },
  { id: "branch", label: "Branch" },
  { id: "terminal", label: "Terminal" },
  { id: "file", label: "File" },
  { id: "globe", label: "Web" },
  { id: "notebook", label: "Notebook" },
  { id: "clock", label: "Clock" },
  { id: "bot", label: "Agent" },
  { id: "shield", label: "Shield" },
  { id: "search", label: "Search" },
  { id: "changes", label: "Changes" },
  { id: "tasks", label: "Tasks" },
  { id: "pin", label: "Pin" },
];

export const GROUP_ICON_SET = new Set<string>(GROUP_ICONS.map((g) => g.id));

/** Dialog to create or rename/re-icon a conversation group. */
export function ThreadGroupDialog(props: {
  open: boolean;
  editing?: ThreadGroup | null;
  onClose: () => void;
  onSave: (name: string, icon: string) => void | Promise<void>;
}) {
  const [name, setName] = createSignal("");
  const [icon, setIcon] = createSignal<string>("folder");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  createEffect(() => {
    if (!props.open) return;
    setName(props.editing?.name ?? "");
    setIcon(props.editing?.icon ?? "folder");
    setError(null);
    setBusy(false);
  });

  const submit = async (e?: Event) => {
    e?.preventDefault();
    const clean = name().trim();
    if (!clean) {
      setError("Enter a group name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await props.onSave(clean, icon());
      props.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that group.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      title={props.editing ? "Edit group" : "New group"}
      onClose={props.onClose}
      footer={
        <>
          <Button kind="quiet" onClick={props.onClose}>
            Cancel
          </Button>
          <Button kind="primary" disabled={busy()} onClick={() => void submit()}>
            {busy() ? "Saving…" : props.editing ? "Save" : "Create group"}
          </Button>
        </>
      }
    >
      <form class="rl-form" onSubmit={(e) => void submit(e)}>
        <label class="rl-field">
          <span>Group name</span>
          <input
            type="text"
            placeholder="Release prep"
            autofocus
            value={name()}
            onInput={(e) => {
              setName(e.currentTarget.value);
              setError(null);
            }}
          />
        </label>
        <div class="rl-field">
          <span>Icon</span>
          <div class="rl-icon-grid">
            <For each={GROUP_ICONS}>
              {(item) => (
                <button
                  type="button"
                  class="rl-icon-pick"
                  aria-pressed={icon() === item.id}
                  aria-label={item.label}
                  title={item.label}
                  data-selected={icon() === item.id ? "" : undefined}
                  onClick={() => setIcon(item.id)}
                >
                  <Icon name={item.id} size={15} />
                </button>
              )}
            </For>
          </div>
        </div>
        <Show when={error()}>
          {(msg) => (
            <p class="rl-form-error" role="alert">
              {msg()}
            </p>
          )}
        </Show>
      </form>
    </Dialog>
  );
}
