import { settings } from "../../lib/app-state";
import { PAGE_SIZES, PAGES } from "../../lib/prefs/pages";
import { Choice, Group } from "../settings/parts";
import { saveSection } from "../shell/data";
import { combosOf, formatCombo } from "../shell/shortcuts";

/** How websites look, which is their own affair except for their size. */
export function PageSettings() {
  const how = () => {
    const keys = [combosOf("zoomIn")[0], combosOf("zoomOut")[0]].filter((c) => c !== undefined);
    const words = "For every site you haven't zoomed yourself.";
    return keys.length < 2
      ? words
      : `${words} Zoom one with ${keys.map(formatCombo).join(" and ")}, and Nagi remembers it.`;
  };
  return (
    <Group title="Web pages">
      <Choice
        label="Page zoom"
        note={how()}
        also="size larger smaller default website magnify"
        value={settings()?.pages.zoom ?? PAGES.zoom}
        options={PAGE_SIZES.map((value) => ({ value, label: `${value}%` }))}
        set={(zoom) => void saveSection("pages", { zoom })}
      />
    </Group>
  );
}
