import { Show } from "solid-js";
import { IconButton, type MenuItem } from "../../ui";
import { openNote, putAway, sheet } from "../sticky";
import { keysOf } from "./shortcuts";
import { arrangement } from "./view";

/** Brings out the sticky note, or puts it away. In the bar of every mode. */
export function NoteButton() {
  return (
    <Show when={arrangement().note}>
      <IconButton
        icon="note"
        label="Sticky note"
        keys={keysOf("note")}
        pressed={!!sheet()}
        onClick={() => (sheet() ? putAway() : void openNote())}
      />
    </Show>
  );
}

/** For the menu with everything, which has it also when there is no room for the button. */
export const noteItem = (): MenuItem => ({
  label: "Sticky note",
  icon: "note",
  hint: keysOf("note"),
  onSelect: () => void openNote(),
});
