import { Group } from "./parts";
import { Sites } from "./Sites";

/** The sites on the new tab page's Sites widget, edited here as well as there. */
export function ShortcutSettings() {
  return (
    <Group title="Shortcuts">
      <Sites list="shortcuts" add="Add shortcut" empty="No shortcuts yet." />
    </Group>
  );
}
