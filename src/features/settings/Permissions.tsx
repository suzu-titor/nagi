/** Every saved choice about what a site may do. */
import { createSignal, For, onMount, Show } from "solid-js";
import type { PermissionState, SitePermission } from "../../lib/commands/system";
import { call } from "../../lib/ipc";
import { attempt } from "../shell/data";
import { Group, Row } from "./parts";
import { PERMISSIONS } from "./permission-words";

const STATES: { value: PermissionState; label: string }[] = [
  { value: "allow", label: "Allow" },
  { value: "deny", label: "Block" },
  { value: "default", label: "Ask next time" },
];

export function Permissions() {
  const [saved, setSaved] = createSignal<SitePermission[]>();
  const load = () =>
    attempt("Couldn't read site permissions", async () => {
      setSaved(await call("permissions_list"));
    });
  onMount(() => void load());

  const set = (permission: SitePermission, state: PermissionState) =>
    void attempt("Couldn't change that permission", async () => {
      await call("permissions_set", { origin: permission.origin, kind: permission.kind, state });
      await load();
    });

  const sites = () => [...new Set((saved() ?? []).map((p) => p.origin))].sort();
  return (
    <>
      <Show when={saved() && sites().length === 0}>
        <p class="se-empty">
          No site has a saved choice. When a page wants your camera, location or another permission,
          Nagi asks you first.
        </p>
      </Show>
      <For each={sites()}>
        {(origin) => (
          <Group title={origin.replace(/^https:\/\//, "")}>
            <For each={(saved() ?? []).filter((p) => p.origin === origin)}>
              {(permission) => (
                <Row label={PERMISSIONS[permission.kind].name} also={origin}>
                  <select
                    class="ui-select"
                    aria-label={`${PERMISSIONS[permission.kind].name} for ${origin}`}
                    onChange={(e) => {
                      const chosen = STATES[e.currentTarget.selectedIndex];
                      if (chosen) set(permission, chosen.value);
                    }}
                  >
                    <For each={STATES}>
                      {(state) => (
                        <option selected={state.value === permission.state}>{state.label}</option>
                      )}
                    </For>
                  </select>
                </Row>
              )}
            </For>
          </Group>
        )}
      </For>
    </>
  );
}
