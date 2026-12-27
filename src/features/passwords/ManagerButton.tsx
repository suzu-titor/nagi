import { Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { KeeperMark } from "./KeeperMark";
import { managerAnchor, managerName, toggleManager } from "./manager";

/** The password manager someone uses, in the bar under its own mark. */
export function ManagerButton() {
  return (
    <Show when={managerName()}>
      {(name) => (
        <button
          type="button"
          class="ui-icon-button pw-button"
          aria-label={name()}
          aria-haspopup="dialog"
          aria-expanded={managerAnchor() !== null}
          title={name()}
          onClick={toggleManager}
        >
          <KeeperMark keeper={settings()?.privacy.passwords ?? "none"} size={16} />
        </button>
      )}
    </Show>
  );
}
