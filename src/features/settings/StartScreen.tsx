import { settings } from "../../lib/app-state";
import { Segmented } from "../../ui";
import { saveSettings } from "../shell/data";
import { Group, Row } from "./parts";

export function StartScreen() {
  return (
    <Group title="Start screen">
      <Row label="Greeting background" also="greeting sky welcome">
        <Segmented
          label="Greeting background"
          value={settings()?.greeting ?? "sky"}
          options={[
            { value: "sky", label: "Sky" },
            { value: "plain", label: "Plain grey" },
          ]}
          onChange={(greeting) => void saveSettings({ greeting })}
        />
      </Row>
    </Group>
  );
}
