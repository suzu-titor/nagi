import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { ProjectScript } from "../../lib/commands/build";
import { call } from "../../lib/ipc";
import { Button, Dialog, IconButton, showToast } from "../../ui";
import { runProjectScript, scriptsOpen, setScriptsOpen } from "../shell/tools";

/** Dialog to view, add, edit, reorder, and run project scripts saved for this workspace. */
export function ScriptsDialog() {
  const [items, setItems] = createSignal<ProjectScript[]>([]);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(false);

  const load = async () => {
    const id = workspace()?.id;
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const list = await call("script_list", { workspaceId: id });
      setItems(list ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load project scripts.");
    } finally {
      setLoading(false);
    }
  };

  createEffect(() => {
    if (scriptsOpen()) void load();
  });

  onCleanup(() => setError(null));

  const add = () => {
    setItems((prev) => [...prev, { id: "", name: "", command: "", onWorktree: false, url: null }]);
  };

  const patch = (index: number, next: Partial<ProjectScript>) => {
    setItems((prev) => prev.map((item, i) => (i === index ? { ...item, ...next } : item)));
  };

  const remove = (index: number) => {
    setItems((prev) => prev.filter((_, i) => i !== index));
  };

  const save = async () => {
    const id = workspace()?.id;
    if (!id) return;
    setSaving(true);
    setError(null);
    try {
      const local = items().filter((s) => !s.shared);
      const saved = await call("script_save", { workspaceId: id, scripts: local });
      setItems(saved);
      setScriptsOpen(false);
      showToast("Saved project scripts.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save scripts.");
    } finally {
      setSaving(false);
    }
  };

  const runNow = (script: ProjectScript) => {
    if (!workspace()?.trusted) {
      setError("Trust this project before running scripts.");
      return;
    }
    if (!script.command.trim()) return;
    setScriptsOpen(false);
    runProjectScript({
      name: script.name.trim() || "Script",
      command: script.command.trim(),
      url: script.url,
    });
  };

  return (
    <Dialog
      open={scriptsOpen()}
      size="medium"
      title="Project scripts"
      onClose={() => setScriptsOpen(false)}
      footer={
        <>
          <Button kind="quiet" onClick={() => setScriptsOpen(false)}>
            Cancel
          </Button>
          <Button kind="primary" disabled={saving()} onClick={() => void save()}>
            {saving() ? "Saving…" : "Save scripts"}
          </Button>
        </>
      }
    >
      <div class="bf-scripts">
        <p class="bf-scripts-note">
          Commands stay ready in the details card and run in the conversation's working folder.
          Shared scripts can also live in <code>nagi.json</code> at the project root.
        </p>
        <Show when={error()}>
          <p class="bf-inline-err" role="alert">
            {error()}
          </p>
        </Show>
        <Show when={!loading()} fallback={<p class="bf-muted">Loading scripts…</p>}>
          <div class="bf-scripts-list">
            <For
              each={items()}
              fallback={
                <p class="bf-muted">
                  No scripts yet. Add a dev server, test runner, or setup command.
                </p>
              }
            >
              {(script, index) => (
                <div class="bf-script-row" data-shared={script.shared ? "" : undefined}>
                  <div class="bf-script-top">
                    <input
                      class="ui-field bf-script-name"
                      aria-label="Script name"
                      placeholder="Name, such as Dev server"
                      readOnly={Boolean(script.shared)}
                      value={script.name}
                      onInput={(e) => patch(index(), { name: e.currentTarget.value })}
                    />
                    <Show when={script.shared}>
                      <span class="bf-script-shared">nagi.json</span>
                    </Show>
                    <IconButton
                      icon="play"
                      label={`Run ${script.name || "script"}`}
                      disabled={!workspace()?.trusted || !script.command.trim()}
                      onClick={() => runNow(script)}
                    />
                    <Show when={!script.shared}>
                      <IconButton
                        icon="trash"
                        label={`Remove ${script.name || "script"}`}
                        onClick={() => remove(index())}
                      />
                    </Show>
                  </div>
                  <input
                    class="ui-field bf-script-cmd"
                    aria-label="Script command"
                    placeholder="Command, such as pnpm dev"
                    readOnly={Boolean(script.shared)}
                    value={script.command}
                    onInput={(e) => patch(index(), { command: e.currentTarget.value })}
                  />
                  <div class="bf-script-opts">
                    <input
                      class="ui-field bf-script-url"
                      aria-label="Address to open"
                      placeholder="Optional address, such as http://localhost:5173"
                      readOnly={Boolean(script.shared)}
                      value={script.url ?? ""}
                      onInput={(e) => patch(index(), { url: e.currentTarget.value.trim() || null })}
                    />
                    <label class="bf-script-check">
                      <input
                        type="checkbox"
                        disabled={Boolean(script.shared)}
                        checked={script.onWorktree}
                        onChange={(e) => patch(index(), { onWorktree: e.currentTarget.checked })}
                      />
                      <span>Run on new worktree</span>
                    </label>
                  </div>
                </div>
              )}
            </For>
          </div>
          <Button kind="quiet" icon="plus" onClick={add}>
            Add script
          </Button>
        </Show>
      </div>
    </Dialog>
  );
}
