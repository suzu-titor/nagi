import { createEffect, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { isWindows } from "../../lib/platform";
import { KeeperMark } from "./KeeperMark";
import { managerAnchor, managerName, toggleManager } from "./manager";

/** The password manager someone uses, in the bar under its own mark. */
export function ManagerButton() {
  createEffect(() => {
    if (isWindows() && managerName()) void call("passwords_prepare").catch(() => {});
  });
  return (
    <Show when={isWindows() && managerName()}>
      {(name) => (
        <button
          type="button"
          class="ui-icon-button pw-button"
          aria-label={name()}
          aria-haspopup="dialog"
          aria-expanded={managerAnchor() !== null}
          title={name()}
          onPointerEnter={() => void call("passwords_wake").catch(() => {})}
          onClick={toggleManager}
        >
          <KeeperMark keeper={settings()?.privacy.passwords ?? "none"} size={16} />
        </button>
      )}
    </Show>
  );
}
