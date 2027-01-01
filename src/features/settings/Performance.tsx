import { createSignal, onMount, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { PERFORMANCE } from "../../lib/prefs/use";
import { askMain, comeHome, isMain } from "../../lib/windows";
import { Button, showToast } from "../../ui";
import { apps } from "../apps/state";
import { attempt, saveSection, saveSettings } from "../shell/data";
import { unlessAtWork } from "../windows/at-work";
import { saveAll } from "../windows/save";
import { Choice, Group, Row, Toggle } from "./parts";
import { openSettings } from "./state";

const SLEEP = [
  { value: 5, label: "After 5 minutes" },
  { value: 15, label: "After 15 minutes" },
  { value: 30, label: "After 30 minutes" },
  { value: 60, label: "After an hour" },
  { value: 0, label: "Never" },
];

/** Saves everything, then starts Nagi again, as closing it would. */
export async function restart(): Promise<void> {
  if (!isMain()) return askMain("restart");
  unlessAtWork("Restart", () => void startAgain());
}
async function startAgain(): Promise<void> {
  const home = await comeHome().catch(() => false);
  if (!home || (await saveAll()) > 0) {
    showToast("Something you wrote could not be saved. Restart Nagi once it is.", {
      error: true,
    });
    return;
  }
  await attempt("Couldn't restart Nagi", () => call("app_restart"));
}

export function PerformanceSettings() {
  const performance = () => settings()?.performance ?? PERFORMANCE;
  const minutes = () => settings()?.suspendAfterMinutes ?? 30;
  const sleep = () =>
    SLEEP.some((s) => s.value === minutes())
      ? SLEEP
      : [{ value: minutes(), label: `After ${minutes()} minutes` }, ...SLEEP];
  /** How drawing was set when Nagi started. Unknown until the core says. */
  const [running, setRunning] = createSignal<boolean>();
  onMount(
    () =>
      void call("app_startup")
        .then((info) => setRunning(info.hardwareAccelerationActive))
        .catch(() => {}),
  );
  const waiting = () => running() !== undefined && running() !== performance().hardwareAcceleration;
  return (
    <>
      <Group title="Memory">
        <Choice
          label="Put background tabs to sleep"
          note="Pauses them, and later frees their memory. A tab may reload when you return to it."
          also="suspend discard unload inactive"
          value={minutes()}
          options={sleep()}
          set={(suspendAfterMinutes) => void saveSettings({ suspendAfterMinutes })}
        />
        <Toggle
          label="Use less memory for hidden tabs"
          note="Asks tabs you are not looking at to give memory back before they sleep."
          also="save memory ram"
          on={performance().saveMemory}
          set={(saveMemory) => void saveSection("performance", { saveMemory })}
        />
        <Show when={apps().items.length}>
          <Row
            label="Apps in the background"
            note="Whether an app on the rail keeps running is set for each one."
            also="background applications keep running"
          >
            <Button onClick={() => openSettings("apps")}>Choose</Button>
          </Row>
        </Show>
      </Group>
      <Group title="Drawing">
        <Toggle
          label="Use hardware acceleration"
          note="Draws with your graphics card. Turn it off if pages flicker or look wrong."
          also="gpu graphics video"
          on={performance().hardwareAcceleration}
          set={(hardwareAcceleration) => void saveSection("performance", { hardwareAcceleration })}
        />
        <Show when={waiting()}>
          <Row
            label="Restart to apply"
            also="hardware acceleration gpu"
            note="Your tabs come back."
          >
            <Button onClick={() => void restart()}>Restart now</Button>
          </Row>
        </Show>
      </Group>
    </>
  );
}
