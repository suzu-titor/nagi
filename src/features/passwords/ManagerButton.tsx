import { Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { isWindows } from "../../lib/platform";
import { KeeperMark } from "./KeeperMark";
import { managerAnchor, managerName, toggleManager } from "./manager";

/** The password manager someone uses, in the bar under its own mark. */
export function ManagerButton() {
  if (!isWindows()) return null;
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
