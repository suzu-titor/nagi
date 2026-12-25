import { settings } from "../../lib/app-state";
import { saveSettings } from "../shell/data";
import { Group, Toggle } from "./parts";
import { Sites } from "./Sites";

export function NewTabBasics() {
  return (
    <>
      <Group title="The page">
        <Toggle
          label="Show the time"
          also="clock date"
          on={settings()?.showClock ?? true}
          set={(showClock) => void saveSettings({ showClock })}
        />
      </Group>
      <Group title="Shortcuts">
        <Sites list="shortcuts" add="Add shortcut" empty="No shortcuts yet." />
      </Group>
    </>
  );
}
