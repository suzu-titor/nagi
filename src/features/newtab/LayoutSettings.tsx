import { createSignal, For, Show } from "solid-js";
import { Button, IconButton, rowsMove } from "../../ui";
import {
  deleteLayout,
  layout,
  loadLayout,
  prefs,
  renameLayout,
  resetLayout,
  saveLayout,
} from "./model";

export function LayoutSettings() {
  const [name, setName] = createSignal("");
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const finish = (id: string, value: string) => {
    if (renaming() !== id) return;
    setRenaming(null);
    renameLayout(id, value);
  };
  return (
    <div class="nt-options">
      <form
        class="nt-save"
        onSubmit={(e) => {
          e.preventDefault();
          saveLayout(name());
          setName("");
        }}
      >
        <input
          class="nt-input"
          type="text"
          aria-label="Name for this layout"
          placeholder="Name this layout"
          maxLength={60}
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
        />
        <Button type="submit" disabled={!name().trim()}>
          Save
        </Button>
      </form>
      <Show
        when={prefs().saved.length}
        fallback={<p class="nt-note">Saved layouts keep their widgets and backdrop.</p>}
      >
        <ul ref={rowsMove} class="nt-layouts" aria-label="Saved layouts">
          <For each={prefs().saved}>
            {(saved) => (
              <li>
                <Show
                  when={renaming() === saved.id}
                  fallback={
                    <button
                      type="button"
                      class="nt-row"
                      aria-current={layout().id === saved.id ? "true" : undefined}
                      onClick={() => loadLayout(saved.id)}
                    >
                      <span>{saved.name}</span>
                      <small>{layout().id === saved.id ? "In use" : "Load"}</small>
                    </button>
                  }
                >
                  <input
                    class="nt-input"
                    aria-label={`New name for ${saved.name}`}
                    maxLength={60}
                    value={saved.name}
                    ref={(el) => queueMicrotask(() => el.select())}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") finish(saved.id, e.currentTarget.value);
                      else if (e.key === "Escape") {
                        e.stopPropagation();
                        setRenaming(null);
                      }
                    }}
                    onBlur={(e) => finish(saved.id, e.currentTarget.value)}
                  />
                </Show>
                <IconButton
                  icon="edit"
                  size={14}
                  label={`Rename ${saved.name}`}
                  onClick={() => setRenaming(saved.id)}
                />
                <IconButton
                  icon="trash"
                  size={14}
                  label={`Delete ${saved.name}`}
                  onClick={() => deleteLayout(saved.id)}
                />
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Button kind="quiet" icon="reload" onClick={resetLayout}>
        Reset to the first layout
      </Button>
    </div>
  );
}
